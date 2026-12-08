const assert = require('node:assert/strict');
const { test, after } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { DatabaseSync } = require('node:sqlite');
const { applyUpdate, planUpdate, findInstalled, inventory, compareVersions, inspectApp, validateData } = require('../scripts/lib/mac-update.cjs');
const { seedProfile } = require('../dist/tests/fixtures/backup-seed.js');
const { updateInProgress } = require('../dist/src/main/update-guard.js');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "nubidal update's ")));
const mac = { skip: process.platform !== 'darwin' || process.arch !== 'arm64' ? 'M칩 Mac 전용 실제 서명·교체 검사' : false };
// Only this run's freshly-created synthetic files; never an installation/profile.
after(() => fs.rmSync(root, { recursive: true }));
const copy = (a, b) => fs.cpSync(a, b, { recursive: true, force: false, errorOnExist: true, verbatimSymlinks: true });
function makeApp(app, version, id = 'io.github.soulj-k.nubidal') {
  const payload = path.join(app, 'Contents/Resources/app');
  fs.mkdirSync(path.join(payload, 'dist/src/main'), { recursive: true });
  fs.mkdirSync(path.join(app, 'Contents/MacOS'), { recursive: true });
  fs.copyFileSync('/bin/echo', path.join(app, 'Contents/MacOS/Nubidal'));
  fs.writeFileSync(path.join(app, 'Contents/Info.plist'), `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>Nubidal</string><key>CFBundleIdentifier</key><string>${id}</string><key>CFBundleShortVersionString</key><string>${version}</string><key>CFBundleVersion</key><string>${version}</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>`);
  fs.writeFileSync(path.join(payload, 'launch.cjs'), `const { app } = require('electron');
const path = require('node:path');
// Resolve on the recipient's Mac; no build-machine path or existing pet is bundled.
const directory = path.join(app.getPath('appData'), 'Nubidal', 'data');
app.setPath('userData', directory);
app.setPath('sessionData', directory);
process.env.JARVIS_PET_USERDATA = directory;
require('./dist/src/main/index.js');
`);
  fs.writeFileSync(path.join(payload, 'package.json'), JSON.stringify({ name: 'my-nubidal', version, main: 'launch.cjs' }));
  fs.writeFileSync(path.join(payload, 'dist/src/main/index.js'), '// synthetic application ' + version);
  sign(app);
}
function sign(app) { execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'pipe' }); }
function fixture(currentVersion = '0.1.1', nextVersion = '0.1.2', id) {
  const dir = fs.mkdtempSync(path.join(root, 'case-')), home = path.join(dir, 'recipient');
  const app = path.join(home, 'Applications/누비달.app'), source = path.join(dir, 'download/누비달.app');
  const data = path.join(home, 'Library/Application Support/Nubidal/data');
  fs.mkdirSync(data, { recursive: true }); seedProfile(data);
  fs.writeFileSync(path.join(data, 'Preferences'), '{"syntheticSetting":true}');
  fs.writeFileSync(path.join(data, 'google-calendar-token.enc'), 'synthetic encrypted token placeholder');
  fs.mkdirSync(path.join(data, 'snapshots')); fs.writeFileSync(path.join(data, 'snapshots/synthetic-history'), 'retained');
  makeApp(app, currentVersion, id); makeApp(source, nextVersion);
  return { dir, home, app, source, data };
}
const assertNoBackup = f => assert.equal(fs.existsSync(path.join(f.home, 'Applications/누비달 업데이트 백업')), false);

test('정식 버전 번호를 숫자로 비교하고 불분명한 형식은 거절한다', () => {
  assert.equal(compareVersions('0.1.10', '0.1.9'), 1);
  assert.equal(compareVersions('1.0.0', '0.99.99'), 1);
  assert.equal(compareVersions('0.1.2', '0.1.2'), 0);
  for (const v of ['01.2.3', '1.2', '1.2.3-beta', '1.2.3\n', '999999999999999999999.1.0']) assert.throws(() => compareVersions(v, '0.1.2'), /VERSION_UNSUPPORTED/);
});
test('자료 폴더의 외부 링크를 따라가지 않고 거절한다', () => {
  const data = fs.mkdtempSync(path.join(root, 'links-'));
  fs.symlinkSync('/private', path.join(data, 'outside'));
  assert.throws(() => inventory(data), /UNSAFE_PATH/);
});
test('앱 없는 환경에서는 설치를 대신하지 않는다', () => {
  // An explicit nonexistent path is selected, never a real machine's app.
  const home = path.join(root, 'no-app'); fs.mkdirSync(home);
  const selected = path.join(home, '누비달.app');
  assert.equal(findInstalled(home, selected), selected);
  assert.equal(fs.existsSync(selected), false);
  assert.throws(() => findInstalled(home, 'relative/누비달.app'), /APP_PATH_INVALID/);
});
test('자동 탐색은 한 설치본만 선택하고 두 설치본이면 중단한다', () => {
  const home = fs.mkdtempSync(path.join(root, 'discovery-')), local = path.join(home, 'Applications/누비달.app');
  fs.mkdirSync(local, { recursive: true });
  const lstat = fs.lstatSync;
  let shared = false;
  fs.lstatSync = (file, ...options) => {
    if (file === '/Applications/누비달.app') {
      if (shared) return { isDirectory: () => true };
      const e = new Error('synthetic absent shared app'); e.code = 'ENOENT'; throw e;
    }
    return lstat(file, ...options);
  };
  try {
    assert.equal(findInstalled(home), local);
    shared = true; assert.throws(() => findInstalled(home), /MULTIPLE_APPS/);
    assert.equal(findInstalled(home, local), local);
    shared = false; fs.rmdirSync(local); assert.throws(() => findInstalled(home), /APP_NOT_FOUND/);
  } finally { fs.lstatSync = lstat; }
});
test('공개 앱은 업데이트 잠금이 있으면 저장소 초기화 전에 시작을 막는다', () => {
  const dir = fs.mkdtempSync(path.join(root, 'guard-')), payload = path.join(dir, '누비달.app/Contents/Resources/app');
  const executable = path.join(dir, '누비달.app/Contents/MacOS/Nubidal');
  fs.mkdirSync(path.join(payload, 'scripts/lib'), { recursive: true });
  fs.writeFileSync(path.join(payload, 'scripts/lib/mac-update.cjs'), '// synthetic marker');
  assert.equal(updateInProgress(true, executable, payload), false);
  fs.mkdirSync(path.join(dir, '.nubidal-update-lock'));
  assert.equal(updateInProgress(true, executable, payload), true);
  assert.equal(updateInProgress(false, executable, payload), false);
  fs.unlinkSync(path.join(payload, 'scripts/lib/mac-update.cjs'));
  assert.equal(updateInProgress(true, executable, payload), false, '개인용·미리보기 앱에는 공개 업데이트 규칙을 적용하지 않는다');
});
test('검사만 할 때는 앱·자료·백업을 변경하지 않는다', mac, () => {
  const f = fixture(), before = inventory(f.data), app = inventory(f.app, { app: true });
  const result = planUpdate(f);
  assert.equal(result.current.version, '0.1.1'); assert.equal(result.next.version, '0.1.2');
  assert.deepEqual(inventory(f.data), before); assert.deepEqual(inventory(f.app, { app: true }), app); assertNoBackup(f);
});
test('업데이트하면 앱만 교체하고 펫·이름·일정·설정·인증·이전 이력의 바이트를 보존한다', mac, () => {
  const f = fixture(), before = inventory(f.data), old = inventory(f.app, { app: true }), next = inventory(f.source, { app: true });
  const events = [], result = applyUpdate(f, message => events.push(message));
  assert.equal(result.updated, true); assert.equal(result.version, '0.1.2'); assert.equal(events.length, 3);
  assert.deepEqual(inventory(f.data), before);
  assert.deepEqual(inventory(path.join(result.backup, 'data')), before);
  assert.deepEqual(inventory(path.join(result.backup, '누비달.app'), { app: true }), old);
  assert.deepEqual(inventory(f.app, { app: true }), next);
  assert.equal(fs.existsSync(path.join(result.backup, 'INCOMPLETE')), false);
  assert.equal(fs.statSync(result.backup).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(result.backup, 'data/google-calendar-token.enc')).mode & 0o777, 0o600);
  assert.equal(fs.existsSync(path.join(f.home, 'Applications/.nubidal-update-lock')), false);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(result.backup, 'manifest.json'))).profileEntries, before);
});
test('같은 버전 재실행은 사본을 더 만들지 않고 오래된 버전은 거절한다', mac, () => {
  const f = fixture('0.1.2', '0.1.2'), before = inventory(f.data);
  assert.equal(applyUpdate(f).updated, false); assert.deepEqual(inventory(f.data), before); assertNoBackup(f);
  const g = fixture('0.1.3', '0.1.2'); assert.throws(() => applyUpdate(g), /DOWNGRADE_REFUSED/); assertNoBackup(g);
});
test('개인용 앱은 캡처 설정과 자료 위치 보존을 위해 교체하지 않는다', mac, () => {
  const f = fixture('0.1.1', '0.1.2', 'local.jarvispet.companion.' + 'a'.repeat(24)), before = inventory(f.app, { app: true });
  assert.throws(() => applyUpdate(f), /PRIVATE_OR_UNKNOWN_APP/);
  assert.deepEqual(inventory(f.app, { app: true }), before); assertNoBackup(f);
});
test('서명이 깨진 새 앱과 저장 위치가 바뀐 앱은 거절한다', mac, () => {
  const f = fixture(); fs.appendFileSync(path.join(f.source, 'Contents/Resources/app/package.json'), '\n');
  assert.throws(() => applyUpdate(f), /SIGNATURE_INVALID/); assertNoBackup(f);
  const g = fixture(); fs.appendFileSync(path.join(g.app, 'Contents/Resources/app/launch.cjs'), '// changed path'); sign(g.app);
  assert.throws(() => applyUpdate(g), /LAUNCHER_UNSUPPORTED/); assertNoBackup(g);
});
test('펫 자료가 없거나 새 형식·깨진 DB이면 새 펫을 만들지 않고 중단한다', mac, () => {
  for (const mode of ['missing', 'future', 'corrupt']) {
    const f = fixture(), pet = path.join(f.data, 'pet/pet.sqlite3'), app = inventory(f.app, { app: true });
    if (mode === 'missing') fs.unlinkSync(pet);
    if (mode === 'future') { const db = new DatabaseSync(pet); db.exec('PRAGMA user_version=999'); db.close(); }
    if (mode === 'corrupt') fs.writeFileSync(pet, 'not a database');
    const before = inventory(f.data);
    assert.throws(() => applyUpdate(f));
    assert.deepEqual(inventory(f.data), before); assert.deepEqual(inventory(f.app, { app: true }), app); assertNoBackup(f);
  }
});
test('자료·앱 경로의 링크와 SQLite 미정리 파일을 거절한다', mac, () => {
  for (const mode of ['data-link', 'app-link', 'wal']) {
    const f = fixture();
    if (mode === 'data-link') { fs.renameSync(f.data, f.data + '-real'); fs.symlinkSync(f.data + '-real', f.data); }
    if (mode === 'app-link') { fs.renameSync(f.app, f.app + '-real'); fs.symlinkSync(f.app + '-real', f.app); }
    if (mode === 'wal') fs.writeFileSync(path.join(f.data, 'pet/pet.sqlite3-wal'), 'synthetic unfinished write');
    assert.throws(() => applyUpdate(f)); assertNoBackup(f);
  }
});
test('실행 잠금이나 다른 업데이트가 있으면 파일을 지우지 않고 중단한다', mac, () => {
  const f = fixture(), lock = path.join(f.data, 'SingletonLock');
  fs.symlinkSync(os.hostname() + '-999999', lock);
  assert.throws(() => applyUpdate(f), /APP_RUNNING/); assert.equal(fs.lstatSync(lock).isSymbolicLink(), true); assertNoBackup(f);
  const g = fixture(), busy = path.join(g.home, 'Applications/.nubidal-update-lock'); fs.mkdirSync(busy);
  assert.throws(() => applyUpdate(g), /UPDATE_LOCKED/); assert.equal(fs.existsSync(busy), true); assertNoBackup(g);
});
test('다른 프로세스가 DB를 사용 중이면 종료를 강요하지 않고 중단한다', mac, async () => {
  const f = fixture();
  const child = spawn(process.execPath, ['-e', `const fs=require('node:fs');fs.openSync(process.argv[1],'r');process.stdout.write('ready');setInterval(()=>{},1000)`, path.join(f.data, 'pet/pet.sqlite3')], { stdio: ['ignore', 'pipe', 'pipe'] });
  try { await once(child.stdout, 'data'); assert.throws(() => applyUpdate(f), /APP_RUNNING/); assertNoBackup(f); }
  finally { child.kill(); await once(child, 'exit'); }
});
test('백업 중 디스크 부족이면 기존 앱·자료는 보존한다', mac, () => {
  const f = fixture(), before = inventory(f.data), old = inventory(f.app, { app: true }), original = fs.copyFileSync;
  fs.copyFileSync = () => { const error = new Error('synthetic disk full'); error.code = 'ENOSPC'; throw error; };
  try { assert.throws(() => applyUpdate(f), /UPDATE_FAILED/); } finally { fs.copyFileSync = original; }
  assert.deepEqual(inventory(f.data), before); assert.deepEqual(inventory(f.app, { app: true }), old);
});
test('교체 직전 자료가 달라지면 앱 교체를 멈춘다', mac, () => {
  const f = fixture(), old = inventory(f.app, { app: true });
  assert.throws(() => applyUpdate(f, message => {
    if (message.startsWith('새 앱')) fs.appendFileSync(path.join(f.data, 'Preferences'), '\n');
  }), /SOURCE_CHANGED/);
  assert.deepEqual(inventory(f.app, { app: true }), old);
});
test('앱 교체 도중 실패하면 이전 앱을 원래 위치로 되돌린다', mac, () => {
  const f = fixture(), old = inventory(f.app, { app: true }), before = inventory(f.data), rename = fs.renameSync;
  fs.renameSync = (a, b) => { if (path.basename(a) === '새 누비달.app') throw new Error('synthetic swap failure'); return rename(a, b); };
  try { assert.throws(() => applyUpdate(f), /UPDATE_ROLLED_BACK/); } finally { fs.renameSync = rename; }
  assert.deepEqual(inventory(f.app, { app: true }), old); assert.deepEqual(inventory(f.data), before);
  assert.equal(fs.existsSync(path.join(f.home, 'Applications/.nubidal-update-lock')), false);
});
test('새 앱 배치 후 실패도 이전 앱으로 복구하고 실패 사본은 남긴다', mac, () => {
  const f = fixture(), old = inventory(f.app, { app: true }), unlink = fs.unlinkSync;
  fs.unlinkSync = file => { if (path.basename(file) === 'INCOMPLETE') throw new Error('synthetic finalization failure'); return unlink(file); };
  let backup;
  try { assert.throws(() => applyUpdate(f), e => { backup = e.backup; return e.message === 'UPDATE_ROLLED_BACK'; }); } finally { fs.unlinkSync = unlink; }
  assert.deepEqual(inventory(f.app, { app: true }), old);
  assert.equal(fs.existsSync(path.join(backup, '교체 실패한 누비달.app')), true);
});
test('복구도 실패하면 잠금과 이전 앱·자료 사본을 남겨 추가 실행을 막는다', mac, () => {
  const f = fixture(), before = inventory(f.data), rename = fs.renameSync;
  let backup;
  fs.renameSync = (a, b) => {
    if (path.basename(a) === '새 누비달.app' || (path.basename(a) === '누비달.app' && b === f.app)) throw new Error('synthetic unrecoverable swap');
    return rename(a, b);
  };
  try { assert.throws(() => applyUpdate(f), error => { backup = error.backup; return error.message === 'ROLLBACK_FAILED'; }); }
  finally { fs.renameSync = rename; }
  assert.equal(fs.existsSync(path.join(f.home, 'Applications/.nubidal-update-lock')), true);
  assert.equal(fs.existsSync(path.join(backup, '누비달.app')), true);
  assert.deepEqual(inventory(path.join(backup, 'data')), before);
  assert.deepEqual(inventory(f.data), before);
});
test('선택 저장소가 없는 오래된 형식도 변환하지 않고 백업·교체한다', mac, () => {
  const f = fixture('0.1.0', '0.1.2'), pet = path.join(f.data, 'pet/pet.sqlite3');
  // The real repository's v1 copy is created before the fixture's hatch upgrade.
  fs.copyFileSync(pet + '.v1-backup', pet);
  for (const name of ['memos.sqlite3', 'tasks.sqlite3']) fs.unlinkSync(path.join(f.data, 'assistant', name));
  const before = inventory(f.data), result = applyUpdate(f);
  assert.equal(result.updated, true); assert.deepEqual(inventory(f.data), before);
  const db = new DatabaseSync(pet, { readOnly: true });
  try { assert.equal(db.prepare('PRAGMA user_version').get().user_version, 1); } finally { db.close(); }
  validateData(path.join(result.backup, 'data'));
});
