import assert from 'node:assert/strict';
import test from 'node:test';
import * as fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { hostname } from 'node:os';
import { runInNewContext } from 'node:vm';
import { pathToFileURL } from 'node:url';
import { writeBackupHelperPayload } from '../scripts/package-backup-helper.mjs';
import { installedLauncher, restoredLauncher, acceptedLaunchers, inspectApplication, backupApplication, verifyBackup, restoreApplication, inventory, stores,
  listSnapshots, restoreSnapshot } from '../scripts/lib/manual-backup.mjs';
const require = createRequire(import.meta.url);
const { seedProfile } = require('../dist/tests/fixtures/backup-seed.js');
const { readProfile } = require('../dist/tests/fixtures/backup-profile.js');
const { CALENDAR_STORE_FILE, NOTIFICATION_INTRODUCTION_MARKER, upgradeCopyFormat } = require('../dist/src/storage/store-formats.js');
const { createSnapshot, upgradePending } = require('../dist/src/storage/snapshots.js');
const { loadOrCreateEgg } = require('../dist/src/storage/pet-repository.js');
const { LifecycleRepository } = require('../dist/src/storage/lifecycle-repository.js');
const { BabyLifeRepository } = require('../dist/src/storage/baby-life-repository.js');
const { GrowthRepository } = require('../dist/src/storage/growth-repository.js');
const { TimerRepository } = require('../dist/src/storage/timer-repository.js');
const { ScheduleRepository } = require('../dist/src/storage/schedule-repository.js');
const { ReminderService } = require('../dist/src/assistant/reminders.js');
const { FollowupRepository } = require('../dist/src/storage/followup-repository.js');
const { TaskRepository } = require('../dist/src/storage/task-repository.js');
const { MemoRepository } = require('../dist/src/storage/memo-repository.js');
const { AppleCalendarRepository } = require('../dist/src/storage/apple-calendar-repository.js');
const { NotificationIntroduction } = require('../dist/src/main/notification-introduction.js');
const desktopTest = {
  skip: process.env.JARVIS_TEST_DESKTOP === '1' ? false : '데스크톱 실행 검사 (--desktop)',
};
const root = process.env.MANUAL_BACKUP_TEST_ROOT;
assert.ok(root && path.isAbsolute(root), 'Use scripts/test-manual-backup.mjs for isolation');
const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function allBytes(dir) {
  const out = {};
  function walk(p) {
    for (const name of fs.readdirSync(p).sort()) {
      const file = path.join(p, name), key = path.relative(dir, file), stat = fs.lstatSync(file);
      if (stat.isDirectory()) { out[key] = 'dir'; walk(file); }
      else out[key] = stat.isSymbolicLink() ? ['link', fs.readlinkSync(file)] : digest(file);
    }
  }
  walk(dir); return out;
}
function sign(app) { execFileSync('/usr/bin/codesign', ['--force','--deep','--sign','-',app], { stdio: 'pipe' }); }
function fixture(seed = seedProfile, launcher = installedLauncher) {
  const dir = fs.mkdtempSync(path.join(root, 'case-'));
  const data = path.join(dir, 'data'); fs.mkdirSync(data); const now = seed(data);
  const app = path.join(dir, 'Source.app'), payload = path.join(app, 'Contents/Resources/app');
  fs.mkdirSync(path.join(payload, 'dist/src/main'), { recursive: true });
  fs.mkdirSync(path.join(payload, 'dist/src/renderer'), { recursive: true });
  fs.mkdirSync(path.join(app, 'Contents/MacOS'), { recursive: true });
  fs.mkdirSync(path.join(app, 'Contents/Frameworks'), { recursive: true });
  // Small signed fixture for filesystem tests; NOT used for Electron assertions.
  fs.copyFileSync('/bin/echo', path.join(app, 'Contents/MacOS/Jarvis Pet'));
  const id = 'local.jarvispet.companion.' + 'a'.repeat(24);
  fs.writeFileSync(path.join(app, 'Contents/Info.plist'), `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>Jarvis Pet</string><key>CFBundleIdentifier</key><string>${id}</string><key>CFBundleName</key><string>Jarvis Pet</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>`);
  fs.writeFileSync(path.join(payload, 'package.json'), JSON.stringify({ name: 'my-jarvis', version: '0.1.0', main: 'launch.cjs' }));
  fs.writeFileSync(path.join(payload, 'launch.cjs'), launcher(data));
  for (const f of ['dist/src/main/index.js','dist/src/main/app.js','dist/src/renderer/index.html','dist/src/renderer/styles.css']) fs.writeFileSync(path.join(payload, f), '// synthetic fixture');
  fs.copyFileSync(process.env.MANUAL_BACKUP_ASSET, path.join(payload, 'dist/src/renderer/retained-appearance.png'));
  sign(app);
  return { dir, data, app, payload, now, backup: path.join(dir, 'backup'), restored: path.join(dir, 'restored') };
}
const save = f => backupApplication({ app: f.app, to: f.backup, confirmClosed: true });
const copy = (a,b) => fs.cpSync(a,b,{recursive:true,force:false,errorOnExist:true,verbatimSymlinks:true});
const setFormat=(file,version)=>{const db=new DatabaseSync(file);try{db.exec(`PRAGMA user_version=${version}`)}finally{db.close()}};
const readFormat=file=>{const db=new DatabaseSync(file,{readOnly:true});try{return db.prepare('PRAGMA user_version').get().user_version}finally{db.close()}};

function seedCalendar(dir, Repository = AppleCalendarRepository) {
  const calendar = new Repository(dir);
  const target = { provider: 'icloud', id: 'test-calendar', sourceId: 'test-source',
    name: '합성 캘린더', source: '합성 계정', confirmedByUser: true };
  try {
    calendar.setTarget({ ...target, version: 'synthetic' });
    calendar.enqueue('synthetic-event', target, { kind: 'all-day', date: '2026-10-10', title: '합성 캘린더 일정' });
    assert.equal(calendar.begin('synthetic-event'), true);
  } finally { calendar.close(); }
}

test('restored launcher permits an absent optional memo but refuses damaged optional and missing required stores', async () => {
  const cases = ['memo-present', 'memo-absent', 'memo-empty', 'memo-link', 'memo-dangling-link', 'required-missing', 'incomplete'];
  for (const kind of cases) {
    const dir = fs.mkdtempSync(path.join(root, 'launcher-check-')), data = path.join(dir, 'data');
    for (const [file] of stores) {
      fs.mkdirSync(path.dirname(path.join(data, file)), { recursive: true });
      fs.writeFileSync(path.join(data, file), 'synthetic store');
    }
    const board = path.join(data, 'assistant/memos.sqlite3');
    if (['memo-absent', 'memo-link', 'memo-dangling-link'].includes(kind)) fs.unlinkSync(board);
    if (kind === 'memo-empty') fs.writeFileSync(board, '');
    if (kind === 'memo-link') fs.symlinkSync(path.join(data, stores[0][0]), board);
    if (kind === 'memo-dangling-link') fs.symlinkSync(path.join(data, 'absent'), board);
    if (kind === 'required-missing') fs.unlinkSync(path.join(data, stores[0][0]));
    if (kind === 'incomplete') fs.writeFileSync(path.join(dir, 'INCOMPLETE'), 'synthetic interrupted restore');
    const before = allBytes(dir), paths = {}, env = {};
    let entered = false, errors = 0, dialogs = 0, exit;
    const app = { setPath: (key, value) => { paths[key] = value; }, whenReady: () => Promise.resolve(), exit: code => { exit = code; } };
    const load = name => {
      if (name === 'electron') return { app, dialog: { showErrorBox: () => { dialogs++; } } };
      if (name === 'node:fs') return fs;
      if (name === 'node:path') return path;
      assert.equal(name, './dist/src/main/index.js'); entered = true;
    };
    runInNewContext(`(function () {\n${restoredLauncher(data)}\n})()`, { require: load, process: { env }, console: { error: () => { errors++; } } });
    await Promise.resolve();
    const allowed = kind === 'memo-present' || kind === 'memo-absent';
    assert.equal(entered, allowed, kind); assert.equal(errors, allowed ? 0 : 1, kind);
    assert.equal(dialogs, allowed ? 0 : 1, kind); assert.equal(exit, allowed ? undefined : 1, kind);
    if (allowed) { assert.equal(paths.userData, data); assert.equal(paths.sessionData, data); assert.equal(env.JARVIS_PET_USERDATA, data); }
    else assert.deepEqual(paths, {}, 'rejection must precede profile binding');
    assert.deepEqual(allBytes(dir), before, 'launcher preflight never creates or changes stores');
  }
});

test('previous restored launcher text stays accepted, with and without its userData marker', () => {
  const data = path.join(root, 'previous-restored-data');
  // Reconstruct the previous template independently of the new optional-aware implementation.
  const previous = `// Created by the manual recovery tool; never initializes a missing profile.
const { app, dialog } = require('electron');
const { lstatSync, existsSync } = require('node:fs');
const path = require('node:path');
const directory = ${JSON.stringify(data)};
try {
  if (existsSync(path.join(path.dirname(directory), 'INCOMPLETE')) || existsSync(path.join(directory, 'INCOMPLETE'))) throw new Error();
  for (const file of ${JSON.stringify(stores.filter(([file]) => file !== CALENDAR_STORE_FILE).map(([file]) => file))}) {
    const stat = lstatSync(path.join(directory, file));
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size === 0) throw new Error();
  }
} catch {
  console.error('RESTORED_PROFILE_NOT_READY');
  app.whenReady().then(() => { dialog.showErrorBox('복원 자료를 확인해 주세요', '완료된 복원 자료가 없어 실행을 중단했습니다. 새 펫은 만들지 않습니다.'); app.exit(1); });
  return;
}
app.setPath('userData', directory);
app.setPath('sessionData', directory);
process.env.JARVIS_PET_USERDATA = directory;
require('./dist/src/main/index.js');
`;
  assert.ok(acceptedLaunchers(data).includes(previous));
  assert.ok(acceptedLaunchers(data).includes(previous.replace('process.env.JARVIS_PET_USERDATA = directory;\n', '')));
});
const range=(from,to)=>Array.from({length:to-from+1},(_,i)=>from+i);
// Everything in pet/ and assistant/ that is not one of the stores (pre-conversion copies).
const extraFiles=dir=>['pet','assistant'].flatMap(folder=>fs.readdirSync(path.join(dir,folder)).map(name=>`${folder}/${name}`)).filter(rel=>!stores.some(([file])=>file===rel));
const storeOnly=(from,dir)=>{fs.mkdirSync(dir);for(const folder of ['pet','assistant'])copy(path.join(from,folder),path.join(dir,folder));return dir;};
// Open one store exactly as app startup does (src/main/app.ts order for the pet chain).
const openers={
  'pet/pet.sqlite3':dir=>{loadOrCreateEgg(dir);new LifecycleRepository(dir,{namePolicy:{trim:true,maxCodePoints:20}}).close();new BabyLifeRepository(dir).close();},
  'assistant/timers.sqlite3':dir=>new TimerRepository(dir).close(),
  'assistant/schedules.sqlite3':dir=>new ScheduleRepository(dir).close(),
  'assistant/followups.sqlite3':dir=>new FollowupRepository(dir).close(),
  // Optional (D-091 ②): made by the first confirmed memo; the seeded profile has one.
  'assistant/tasks.sqlite3':dir=>TaskRepository.open(dir,{create:true}).close(),
  'assistant/memos.sqlite3':dir=>MemoRepository.open(dir,{create:true}).close(),
  [CALENDAR_STORE_FILE]: dir => {
    const calendar = new AppleCalendarRepository(dir);
    try { calendar.wasSaved('synthetic'); } finally { calendar.close(); }
  },
};
// Historical layouts no repository can create any more (same as timer-v02 / recurrence tests).
// Every other older format comes from the copies the pet repositories keep while seeding.
const historical={
  'assistant/timers.sqlite3':{1:`CREATE TABLE timers(id TEXT PRIMARY KEY,started_at INTEGER,due_at INTEGER,duration_ms INTEGER,status TEXT,reason TEXT,system_delivery TEXT,app_displayed INTEGER);
    CREATE UNIQUE INDEX one_pending_timer ON timers(status) WHERE status='pending';
    INSERT INTO timers VALUES('old',1000,301000,300000,'acknowledged','late','shown',1);
    PRAGMA application_id=${0x4a505432}; PRAGMA user_version=1;`},
  'assistant/schedules.sqlite3':{1:`CREATE TABLE schedules (id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('alarm','reminder')), content TEXT NOT NULL, due_at INTEGER NOT NULL,
    local_date_time TEXT NOT NULL, time_zone TEXT NOT NULL, utc_offset_minutes INTEGER NOT NULL, created_at INTEGER NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('pending','due','cancelled','acknowledged')), reason TEXT CHECK(reason IN ('on-time','late','recovered')),
    system_delivery TEXT NOT NULL CHECK(system_delivery IN ('not-requested','requested','shown','failed','unsupported','unknown')),
    app_displayed INTEGER NOT NULL CHECK(app_displayed IN (0,1))) STRICT;
    INSERT INTO schedules VALUES ('old-v1','reminder','합성 형식1 일정',${Date.UTC(2026,8,27,1)},'2026-09-27 10:00','Asia/Seoul',540,${Date.UTC(2026,8,27)},'acknowledged','on-time','shown',1);
    PRAGMA application_id=${0x4a505333}; PRAGMA user_version=1;`},
};
/** Replace `file` in a seeded profile with a genuine store of `format`. */
function useFormat(data,file,format){
  const [,,newest]=stores.find(([f])=>f===file),target=path.join(data,file);
  if(format===newest)return;
  const kept=extraFiles(data).find(rel=>rel.startsWith(file+'.')&&upgradeCopyFormat(rel)===format);
  if(kept){
    fs.copyFileSync(path.join(data,kept),target);
    // A store at this format has only ever kept copies of earlier formats.
    for(const rel of extraFiles(data))if(rel.startsWith(file+'.')&&upgradeCopyFormat(rel)>=format)fs.unlinkSync(path.join(data,rel));
    return;
  }
  if (file === 'assistant/schedules.sqlite3' && format === 2) {
    // The added columns are the only schema difference. Preserve the pre-existing rows and links.
    const db = new DatabaseSync(target);
    try {
      db.exec('ALTER TABLE recurrences DROP COLUMN short_month; ALTER TABLE recurrences DROP COLUMN day_of_month; PRAGMA user_version=2;');
    } finally { db.close(); }
    return;
  }
  const sql=historical[file]?.[format];
  assert.ok(sql,`${file} 형식 ${format}: 앱이 여는 형식인데 실제 예시 자료가 없습니다. 이 형식의 예시를 검사에 추가하세요.`);
  fs.unlinkSync(target);const db=new DatabaseSync(target);try{db.exec(sql)}finally{db.close()}
}

test('manual backup preserves profile, complete signed app and appearance; restore rebinds only a new copy', () => {
  const f = fixture(), initial = allBytes(f.data), code = inventory(f.app);
  assert.equal(inspectApplication(f.app).data, f.data); save(f);
  assert.deepEqual(verifyBackup(f.backup).manifest.profileFiles, JSON.parse(fs.readFileSync(path.join(f.backup,'manifest.json'))).profileFiles);
  const saved = allBytes(f.backup);
  const r = restoreApplication({backup:f.backup,to:f.restored});
  assert.equal(r.launched,false); assert.deepEqual(readProfile(r.data),readProfile(f.data));
  assert.equal(inspectApplication(r.app).data,r.data);
  assert.notEqual(inspectApplication(r.app).bundleId,inspectApplication(f.app).bundleId);
  assert.equal(digest(path.join(r.app,'Contents/Resources/app/dist/src/renderer/retained-appearance.png')),digest(path.join(f.payload,'dist/src/renderer/retained-appearance.png')));
  assert.deepEqual(allBytes(f.backup),saved);assert.deepEqual(allBytes(f.data),initial);assert.deepEqual(inventory(f.app),code);
  assert.equal(fs.statSync(f.backup).mode & 0o777,0o700);
  // A restored app can be backed up again, with its new path, without old data.
  backupApplication({app:r.app,to:path.join(f.dir,'second-backup'),confirmClosed:true});
});

test('device-local Google credentials stay in the source and cannot enter a backup or restore', () => {
  const f = fixture();
  const credentials = [
    'google-calendar-oauth.json',
    'google-calendar-token.enc',
    'google-calendar-token-00000000-0000-4000-8000-000000000000.tmp',
  ];
  for (const name of credentials) fs.writeFileSync(path.join(f.data, name), 'synthetic credential placeholder');
  const before = allBytes(f.data);
  save(f);
  const verified = verifyBackup(f.backup);
  const restored = restoreApplication({ backup: f.backup, to: f.restored });
  for (const name of credentials) {
    assert.ok(verified.manifest.excluded.includes(name));
    assert.ok(!fs.existsSync(path.join(verified.data, name)));
    assert.ok(!fs.existsSync(path.join(restored.data, name)));
  }
  assert.deepEqual(allBytes(f.data), before);
  const retry = () => backupApplication({ app: f.app, to: f.backup + '-retry', confirmClosed: true });
  const nearMatch = path.join(f.data, 'google-calendar-token-other.tmp');
  fs.writeFileSync(nearMatch, 'unknown profile entry');
  assert.throws(retry, /UNKNOWN_PROFILE_FILE/);
  fs.unlinkSync(nearMatch);
  const token = path.join(f.data, credentials[1]);
  fs.unlinkSync(token);
  fs.symlinkSync(path.join(f.data, credentials[0]), token);
  const linked = allBytes(f.data);
  assert.throws(retry, /REGULAR_FILE_REQUIRED/);
  assert.deepEqual(allBytes(f.data), linked);
  fs.unlinkSync(token);
  fs.mkdirSync(token);
  const directory = allBytes(f.data);
  assert.throws(retry, /REGULAR_FILE_REQUIRED/);
  assert.deepEqual(allBytes(f.data), directory);
  assert.ok(!fs.existsSync(f.backup + '-retry'));
  fs.writeFileSync(path.join(verified.data, credentials[0]), 'unexpected backup entry');
  assert.throws(() => verifyBackup(f.backup), /BACKUP_CHECKSUM_MISMATCH/);
});

test('Finder view metadata in the source or an opened backup does not block verify or restore', () => {
  const f=fixture(),expected=readProfile(f.data);fs.writeFileSync(path.join(f.data,'pet/.DS_Store'),'finder');save(f);
  assert.ok(!fs.existsSync(path.join(f.backup,'data/pet/.DS_Store')));
  for(const file of ['.DS_Store','data/.DS_Store','data/pet/.DS_Store','data/assistant/.DS_Store'])fs.writeFileSync(path.join(f.backup,file),'finder');
  const saved=allBytes(f.backup);verifyBackup(f.backup);
  const r=restoreApplication({backup:f.backup,to:f.restored});assert.deepEqual(readProfile(r.data),expected);
  assert.ok(!fs.existsSync(path.join(r.data,'pet/.DS_Store')));assert.deepEqual(allBytes(f.backup),saved);
  fs.writeFileSync(path.join(f.backup,'data/unknown.json'),'preserve');assert.throws(()=>verifyBackup(f.backup));
});

test('every overlap rejection preserves the input tree and permits a separate valid retry', () => {
  const f=fixture();save(f);
  const alias=path.join(f.dir,'alias');fs.symlinkSync(f.data,alias);
  const store=path.join(f.dir,'store');fs.symlinkSync(path.join(f.data,'pet'),store);
  const bakAlias=path.join(f.dir,'backup-alias');fs.symlinkSync(path.join(f.backup,'data/pet'),bakAlias);
  const cases=[
    [()=>backupApplication({app:f.app,to:path.join(f.data,'nested'),confirmClosed:true})],
    [()=>backupApplication({app:f.app,to:`${store}/../nested`,confirmClosed:true})],
    [()=>backupApplication({app:f.app,to:path.join(alias,'nested'),confirmClosed:true})],
    [()=>backupApplication({app:f.app,to:path.join(f.app,'nested'),confirmClosed:true})],
    [()=>backupApplication({app:f.app,to:f.dir,confirmClosed:true})],
    [()=>restoreApplication({backup:f.backup,to:path.join(f.backup,'data/nested')})],
    [()=>restoreApplication({backup:f.backup,to:`${bakAlias}/../../nested`})],
    [()=>restoreApplication({backup:f.backup,to:path.join(f.data,'nested')})],
    [()=>restoreApplication({backup:f.backup,to:path.join(f.app,'nested')})],
  ];
  for (const [i,[attempt]] of cases.entries()) {
    const before=allBytes(f.dir);assert.throws(attempt,/PATH_OVERLAP/);assert.deepEqual(allBytes(f.dir),before);
    const r=restoreApplication({backup:f.backup,to:path.join(f.dir,'retry-'+i)});assert.deepEqual(readProfile(r.data),readProfile(f.data));
  }
});

test('missing parents, existing destinations and links fail without changing any input', () => {
  const f=fixture();save(f);
  for (const kind of ['empty','file','link','dangling','missing-parent']) {
    const target=path.join(f.dir,kind);
    if(kind==='empty')fs.mkdirSync(target);
    if(kind==='file')fs.writeFileSync(target,'keep');
    if(kind==='link')fs.symlinkSync(path.join(f.dir,'file'),target);
    if(kind==='dangling')fs.symlinkSync(path.join(f.dir,'never-created'),target);
    const to=kind==='missing-parent'?path.join(target,'new'):target,before=allBytes(f.dir);
    assert.throws(()=>backupApplication({app:f.app,to,confirmClosed:true}));
    assert.throws(()=>restoreApplication({backup:f.backup,to}));assert.deepEqual(allBytes(f.dir),before);
  }
});

test('normal-exit confirmation and open-file rejection precede copying', async () => {
  const f=fixture(),before=allBytes(f.dir);
  assert.throws(()=>backupApplication({app:f.app,to:f.backup}),/CONFIRM_CLEAN_EXIT_REQUIRED/);
  const child=spawn(process.execPath,['-e',`const fs=require('node:fs');fs.openSync(process.argv[1],'r');console.log('READY');setInterval(()=>{},1000);`,path.join(f.data,stores[0][0])],{stdio:['ignore','pipe','pipe']});
  try { await once(child.stdout,'data');assert.throws(()=>save(f),/APP_OR_PROFILE_IN_USE/);assert.deepEqual(allBytes(f.dir),before); }
  finally { const exited=once(child,'exit');child.kill('SIGTERM');await exited; }
  save(f);
});

test('missing, empty, corrupt, unsupported and foreign DBs preserve their source and create no target', () => {
  const f=fixture();
  seedCalendar(f.data);
  for(const [file,id,,,,presence] of stores) for(const damage of ['missing','empty','corrupt','future','foreign']) {
    // A missing optional store is an ordinary older profile (its own test below), not damage.
    if(damage==='missing'&&presence==='optional')continue;
    const original=fs.readFileSync(path.join(f.data,file));
    try {
      if(damage==='missing')fs.unlinkSync(path.join(f.data,file));
      else if(['empty','corrupt'].includes(damage))fs.writeFileSync(path.join(f.data,file),damage==='empty'?'':'synthetic damaged data');
      else {const db=new DatabaseSync(path.join(f.data,file));try{db.exec(damage==='future'?'PRAGMA user_version=999':`PRAGMA application_id=${id === 0 ? 1 : 0}`)}finally{db.close()}}
      const before=allBytes(f.dir);assert.throws(()=>save(f));assert.deepEqual(allBytes(f.dir),before);
    } finally {fs.writeFileSync(path.join(f.data,file),original);}
  }
});

test('the shared format list matches what each repository writes and still converts; every copy it keeps is accepted', () => {
  const fresh=fs.mkdtempSync(path.join(root,'formats-'));
  for(const [file] of stores){assert.ok(openers[file],`${file}: 이 저장소를 앱처럼 여는 방법을 검사에 추가하세요.`);openers[file](fresh);}
  // A new pet passes through every pet conversion and keeps a real copy of each older format.
  for(const rel of extraFiles(fresh))assert.notEqual(upgradeCopyFormat(rel),null,`${rel}: 백업 도구가 모르는 변환 사본 이름`);
  for(const [file,id,newest,oldest] of stores) {
    assert.equal(readFormat(path.join(fresh,file)),newest,`${file}: 저장소가 실제로 쓰는 형식과 store-formats.ts의 최신 형식이 다릅니다. 목록과 백업 도구를 함께 갱신하세요.`);
    const db=new DatabaseSync(path.join(fresh,file),{readOnly:true});try{assert.equal(db.prepare('PRAGMA application_id').get().application_id,id,file)}finally{db.close()}
    // No header-based dispatch in the calendar repository; the backup checks its schema.
    if (file === CALENDAR_STORE_FILE) continue;
    const opened=[];
    for(const format of range(0,newest+2)) {
      const dir=storeOnly(fresh,fs.mkdtempSync(path.join(root,'probe-'))+'/p');
      for(const rel of extraFiles(dir))fs.unlinkSync(path.join(dir,rel));
      setFormat(path.join(dir,file),format);
      let ok=true;try{openers[file](dir);}catch{ok=false;}
      // ADR-001: a conversion first keeps a copy of the old format, so a format the repository
      // starts converting leaves one even when this relabelled synthetic schema then fails.
      const kept=extraFiles(dir).map(rel=>[rel,upgradeCopyFormat(rel)]);
      for(const [rel,copyFormat] of kept)assert.notEqual(copyFormat,null,`${rel}: 저장소가 남긴 변환 사본 이름을 백업 도구가 거절합니다.`);
      if(ok||kept.some(([,copyFormat])=>copyFormat===format))opened.push(format);
    }
    assert.deepEqual(opened,range(oldest,newest),`${file}: 앱이 여는 형식과 store-formats.ts가 다릅니다. 백업 도구·스냅샷이 모르는 형식이 생겼습니다.`);
  }
});

test('backup, verify, restore, snapshot and snapshot restore accept every format the app opens, from genuine stores', () => {
  for(const [file,,newest,oldest] of stores) for(const format of range(oldest,newest)) {
    const f=fixture();useFormat(f.data,file,format);
    if (file === CALENDAR_STORE_FILE) seedCalendar(f.data);
    assert.equal(readFormat(path.join(f.data,file)),format);
    const source=allBytes(f.data);
    save(f);verifyBackup(f.backup);
    const restored=restoreApplication({backup:f.backup,to:f.restored});
    assert.equal(digest(path.join(restored.data,file)),digest(path.join(f.data,file)),`${file} 형식 ${format}`);
    assert.deepEqual(allBytes(f.data),source,'the source stays untouched');
    // The app's own snapshot copier takes the same format and marks it as pre-conversion.
    assert.equal(upgradePending(f.data),format<newest);
    const name=createSnapshot(f.data,'pre-upgrade',f.now,'0.1.0');
    const fromSnapshot=restoreSnapshot({app:f.app,snapshot:name,to:path.join(f.dir,'from-snapshot'),confirmClosed:true});
    assert.equal(fromSnapshot.formats[file],format);assert.equal(fromSnapshot.olderFormat,format<newest);
    if (file === CALENDAR_STORE_FILE) {
      const calendar = new AppleCalendarRepository(fromSnapshot.data);
      try {
        assert.equal(calendar.target()?.id, 'test-calendar');
        assert.equal(calendar.get('synthetic-event')?.uncertain, true);
      } finally { calendar.close(); }
    }
    // Both restored copies open in the app, which converts the older store (in scratch copies).
    for(const copyRoot of [restored.data,fromSnapshot.data]) {
      const scratch=storeOnly(copyRoot,path.join(fs.mkdtempSync(path.join(root,'open-')),'p'));
      for(const [store] of stores)openers[store](scratch);
      assert.equal(readFormat(path.join(scratch,file)),newest);
    }
  }
});

test('a profile without the optional memo board (every older build, every baby) backs up, verifies, restores and snapshots unchanged', () => {
  const f=fixture(),board='assistant/memos.sqlite3';
  fs.unlinkSync(path.join(f.data,board));const source=allBytes(f.data),expected=readProfile(f.data);
  assert.equal(expected.memos,null);
  save(f);const {manifest}=verifyBackup(f.backup);
  assert.equal(manifest.profileFiles[board],undefined);assert.equal(fs.existsSync(path.join(f.backup,'data',board)),false);
  const restored=restoreApplication({backup:f.backup,to:f.restored});
  assert.equal(fs.existsSync(path.join(restored.data,board)),false);assert.deepEqual(readProfile(restored.data),expected);
  const name=createSnapshot(f.data,'daily',f.now,'0.1.0');
  assert.equal(fs.existsSync(path.join(f.data,'snapshots',name,board)),false);
  const [entry]=listSnapshots(f.app);assert.equal(entry.restorable,true);assert.equal(entry.formats[board],undefined);
  const fromSnapshot=restoreSnapshot({app:f.app,snapshot:name,to:path.join(f.dir,'from-snapshot'),confirmClosed:true});
  assert.deepEqual(readProfile(fromSnapshot.data),expected);
  assert.deepEqual(Object.fromEntries(Object.entries(allBytes(f.data)).filter(([key])=>!key.startsWith('snapshots'))),source,'nothing but the new snapshot folder appears');
  // Once a memo is kept, the board travels with the backup and a broken row is refused like any store.
  const g=fixture();save(g);assert.ok(verifyBackup(g.backup).manifest.profileFiles[board]);
  const db=new DatabaseSync(path.join(g.data,board));try{db.exec("INSERT INTO memos VALUES ('bad','',1)")}finally{db.close()}
  const before=allBytes(g.dir);assert.throws(()=>backupApplication({app:g.app,to:path.join(g.dir,'again'),confirmClosed:true}),/INVALID_MEMO_RECORDS/);assert.deepEqual(allBytes(g.dir),before);
  // A snapshot holding the board lists it; a board missing from the manifest, or a listed board missing, is incomplete.
  const h=fixture(),name2=createSnapshot(h.data,'quit',h.now,'0.1.0'),folder=path.join(h.data,'snapshots');
  assert.ok(JSON.parse(fs.readFileSync(path.join(folder,name2,'manifest.json'))).stores[board]);
  const damages={
    'unlisted-board':d=>{const m=JSON.parse(fs.readFileSync(path.join(d,'manifest.json')));delete m.stores[board];fs.writeFileSync(path.join(d,'manifest.json'),JSON.stringify(m));},
    'listed-but-missing':d=>fs.unlinkSync(path.join(d,board)),
  };
  for(const [i,[damage,apply]] of Object.entries(damages).entries()){
    const damaged=`20261002T00000000${i}Z-quit-00000${i}`;copy(path.join(folder,name2),path.join(folder,damaged));apply(path.join(folder,damaged));
    assert.throws(()=>restoreSnapshot({app:h.app,snapshot:damaged,to:path.join(h.dir,'r-'+i),confirmClosed:true}),/SNAPSHOT_INCOMPLETE/,damage);
  }
});

test('below the oldest format, above the newest, and copy names no repository writes are refused', () => {
  for(const [file,,newest,oldest] of stores) for(const version of [oldest-1,newest+1]) {
    const f=fixture();
    if (file === CALENDAR_STORE_FILE) seedCalendar(f.data);
    setFormat(path.join(f.data,file),version);
    const untouched=allBytes(f.dir);assert.throws(()=>save(f),/UNSUPPORTED_STORE_FORMAT/);assert.deepEqual(allBytes(f.dir),untouched);
  }
  const f=fixture();
  for(const name of ['pet/pet.sqlite3.v7-backup','pet/pet.sqlite3.v0-backup','pet/pet.sqlite3.v01-backup','pet/pet.sqlite3.v1-backup-1-2',
    'assistant/timers.sqlite3.v1-backup','assistant/schedules.sqlite3.v3-backup-1-2','assistant/followups.sqlite3.v1-backup-1-2',
    'assistant/memos.sqlite3.v1-backup-1-2','assistant/memos.sqlite3-journal']) {
    fs.writeFileSync(path.join(f.data,name),'synthetic');const before=allBytes(f.dir);
    assert.throws(()=>save(f),/UNKNOWN_STORE_FILE_OR_SIDECAR/,name);assert.deepEqual(allBytes(f.dir),before);fs.unlinkSync(path.join(f.data,name));
  }
});

test('snapshots are listed without private contents; restore-snapshot builds a new copy and changes nothing else', () => {
  const f=fixture(),expected=readProfile(f.data);
  seedCalendar(f.data);
  const name=createSnapshot(f.data,'daily',f.now,'0.1.0');
  // Later live changes must not reach a restore from the earlier snapshot.
  const timers=new TimerRepository(f.data);try{timers.insert('timer-after-snapshot',f.now,60000,'합성 나중 타이머')}finally{timers.close()}
  const data=allBytes(f.data),app=inventory(f.app);
  const listed=spawnSync(process.execPath,['scripts/pet-backup.mjs','snapshots','--app',f.app],{encoding:'utf8'});
  assert.equal(listed.status,0,listed.stderr);assert.doesNotMatch(listed.stdout,/복구시험별|합성 종료 중|timer-future|합성 나중|합성 메모|주차 B2/);
  const [entry]=JSON.parse(listed.stdout).snapshots;
  assert.equal(entry.name,name);assert.equal(entry.reason,'daily');assert.equal(entry.restorable,true);assert.equal(entry.olderFormat,false);
  assert.deepEqual(entry.formats,Object.fromEntries(stores.map(([file,,newest])=>[file,newest])));
  const r=spawnSync(process.execPath,['scripts/pet-backup.mjs','restore-snapshot','--app',f.app,'--snapshot',name,'--to',f.restored,'--confirm-closed'],{encoding:'utf8'});
  assert.equal(r.status,0,r.stderr);assert.doesNotMatch(r.stdout,/복구시험별|합성 종료 중|timer-future|합성 나중|합성 메모|주차 B2/);
  const result=JSON.parse(r.stdout);assert.equal(result.launched,false);assert.equal(result.notice,undefined);
  assert.deepEqual(readProfile(result.data),expected);assert.notDeepEqual(readProfile(f.data).timers,expected.timers);
  assert.equal(inspectApplication(result.app).data,result.data);assert.notEqual(inspectApplication(result.app).bundleId,inspectApplication(f.app).bundleId);
  assert.deepEqual(fs.readdirSync(f.restored).sort(),['Jarvis Pet.app','data','restoration.json']);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.restored,'restoration.json'))).snapshot.name,name);
  assert.deepEqual(allBytes(f.data),data);assert.deepEqual(inventory(f.app),app);
  // The restored copy is an ordinary app + data: the regular backup tool accepts it.
  backupApplication({app:result.app,to:path.join(f.dir,'restored-backup'),confirmClosed:true});
});

test('restore-snapshot refuses unconfirmed, running, locked, misnamed, overlapping, incomplete or damaged cases without changes', async () => {
  const f=fixture(),name=createSnapshot(f.data,'quit',f.now,'0.1.0'),folder=path.join(f.data,'snapshots');
  const attempt=(snapshot,to=f.restored,confirmClosed=true)=>restoreSnapshot({app:f.app,snapshot,to,confirmClosed});
  const refuses=(run,code)=>{const before=allBytes(f.dir);assert.throws(run,code);assert.deepEqual(allBytes(f.dir),before);};
  refuses(()=>attempt(name,f.restored,false),/CONFIRM_CLEAN_EXIT_REQUIRED/);
  for(const bad of ['../x','..','20261013T000000000Z-daily-abcdef/../../pet',name+'/pet',path.join(f.dir,name),path.join(f.data,'pet',name)])refuses(()=>attempt(bad),/SNAPSHOT_NAME_INVALID/);
  refuses(()=>attempt('20200101T000000000Z-daily-000000'),/SNAPSHOT_NOT_FOUND/);
  refuses(()=>attempt(name,path.join(folder,'inside')),/PATH_OVERLAP/);
  fs.writeFileSync(path.join(f.data,'SingletonLock'),'synthetic');refuses(()=>attempt(name),/PROFILE_LOCK_PRESENT/);fs.unlinkSync(path.join(f.data,'SingletonLock'));
  const child=spawn(process.execPath,['-e',`require('node:fs').openSync(process.argv[1],'r');console.log('READY');setInterval(()=>{},1000);`,path.join(f.data,stores[2][0])],{stdio:['ignore','pipe','pipe']});
  try{await once(child.stdout,'data');refuses(()=>attempt(name),/APP_OR_PROFILE_IN_USE/);}
  finally{const exited=once(child,'exit');child.kill('SIGTERM');await exited;}
  const damages={
    'missing-store':d=>{fs.unlinkSync(path.join(d,stores[3][0]));const m=JSON.parse(fs.readFileSync(path.join(d,'manifest.json')));delete m.stores[stores[3][0]];fs.writeFileSync(path.join(d,'manifest.json'),JSON.stringify(m));},
    'extra-file':d=>fs.writeFileSync(path.join(d,'assistant/notes.txt'),'synthetic'),
    'altered-store':d=>{const db=new DatabaseSync(path.join(d,stores[1][0]));try{db.exec("UPDATE timers SET title='synthetic altered'")}finally{db.close()}},
    'manifest':d=>fs.writeFileSync(path.join(d,'manifest.json'),'null'),
    'future-format':d=>{const file=path.join(d,stores[0][0]);setFormat(file,999);const m=JSON.parse(fs.readFileSync(path.join(d,'manifest.json')));m.stores[stores[0][0]].sha256=digest(file);fs.writeFileSync(path.join(d,'manifest.json'),JSON.stringify(m));},
  };
  const codes={'missing-store':/SNAPSHOT_INCOMPLETE/,'extra-file':/SNAPSHOT_INCOMPLETE/,'altered-store':/SNAPSHOT_CHECKSUM_MISMATCH/,manifest:/SNAPSHOT_MANIFEST_INVALID/,'future-format':/UNSUPPORTED_STORE_FORMAT/};
  for(const [i,[damage,apply]] of Object.entries(damages).entries()) {
    const damaged=`20261001T00000000${i}Z-quit-00000${i}`;copy(path.join(folder,name),path.join(folder,damaged));apply(path.join(folder,damaged));
    refuses(()=>attempt(damaged),codes[damage]);
    const listed=listSnapshots(f.app).find(s=>s.name===damaged);assert.equal(listed.restorable,false,damage);assert.match(listed.problem,codes[damage]);
  }
  assert.equal(listSnapshots(f.app).find(s=>s.name===name).restorable,true);
  attempt(name);assert.ok(!fs.existsSync(path.join(f.restored,'INCOMPLETE')));
  // A name pasted with spaces or a trailing slash, or as the snapshot folder's full path, means that snapshot.
  for(const [i,pasted] of [` ${name} `,`${name}/`,path.join(folder,name)].entries())
    assert.equal(attempt(pasted,path.join(f.dir,'pasted-'+i)).snapshot,name);
});

test('a lock left by a vanished process is ignored only with --stale-lock-ok; live, foreign or unreadable locks stay refused', async () => {
  const f=fixture(),lock=path.join(f.data,'SingletonLock');
  const setLock=target=>{try{fs.unlinkSync(lock)}catch{}fs.symlinkSync(target,lock);};
  const refuses=(run,code)=>{const before=allBytes(f.dir);assert.throws(run,code);assert.deepEqual(allBytes(f.dir),before);};
  const stale=(to,staleLockOk=true)=>backupApplication({app:f.app,to,confirmClosed:true,staleLockOk});
  // A process that has exited: its pid no longer exists (Electron's lock target is `<hostname>-<pid>`).
  const gone=spawn(process.execPath,['-e','0'],{stdio:'ignore'});await once(gone,'exit');
  setLock(`${hostname()}-${gone.pid}`);
  refuses(()=>stale(f.backup,false),/PROFILE_LOCK_PRESENT/);
  refuses(()=>stale(f.backup,'yes'),/PROFILE_LOCK_PRESENT/); // only the boolean true counts
  const before=allBytes(f.data);
  const result=stale(f.backup);
  assert.equal(result.staleLockIgnored,true);
  assert.deepEqual(allBytes(f.data),before,'the lock link is left exactly as it was');
  const manifest=JSON.parse(fs.readFileSync(path.join(f.backup,'manifest.json')));
  assert.equal(manifest.staleLockIgnored,true);assert.ok(manifest.excluded.includes('SingletonLock'));
  assert.ok(!fs.existsSync(path.join(f.backup,'data','SingletonLock')));
  verifyBackup(f.backup);
  const restored=restoreApplication({backup:f.backup,to:f.restored});
  fs.unlinkSync(lock); // the verification reader (backup-profile.ts) knows no lock entry; compare the stores themselves
  assert.deepEqual(readProfile(restored.data),readProfile(f.data));
  // Without a lock, the option changes nothing in the result.
  const plain=stale(path.join(f.dir,'plain-backup'));
  assert.equal(plain.staleLockIgnored,undefined);assert.equal(JSON.parse(fs.readFileSync(path.join(plain.backup,'manifest.json'))).staleLockIgnored,undefined);
  // The lock's owner is still running: refused even with the option, and nothing is written.
  const live=spawn(process.execPath,['-e','console.log("READY");setInterval(()=>{},1000);'],{stdio:['ignore','pipe','pipe']});
  try{await once(live.stdout,'data');setLock(`${hostname()}-${live.pid}`);refuses(()=>stale(path.join(f.dir,'live-backup')),/PROFILE_LOCK_ACTIVE/);}
  finally{const exited=once(live,'exit');live.kill('SIGTERM');await exited;}
  // Locks the tool cannot attribute to a vanished process of this Mac are refused as before.
  for(const target of [`other-host-${gone.pid}`,`${hostname()}-0`,`${hostname()}-1`,`${hostname()}`,'',`${hostname()}-${gone.pid}x`,`${hostname()}-99999999999`]) {
    setLock(target);refuses(()=>stale(path.join(f.dir,'refused-backup')),/PROFILE_LOCK_PRESENT/);
  }
  fs.unlinkSync(lock);fs.writeFileSync(lock,'synthetic regular file');
  refuses(()=>stale(path.join(f.dir,'refused-backup')),/PROFILE_LOCK_PRESENT/);
  fs.unlinkSync(lock);
  // restore-snapshot has no such option: a leftover lock still refuses it.
  setLock(`${hostname()}-${gone.pid}`);
  const name=createSnapshot(f.data,'quit',f.now,'0.1.0');
  refuses(()=>restoreSnapshot({app:f.app,snapshot:name,to:path.join(f.dir,'snap-restore'),confirmClosed:true}),/PROFILE_LOCK_PRESENT/);
  // CLI: the flag is accepted for backup only, and the success output names no private contents.
  const cli=spawnSync(process.execPath,['scripts/pet-backup.mjs','backup','--app',f.app,'--to',path.join(f.dir,'cli-backup'),'--confirm-closed','--stale-lock-ok'],{encoding:'utf8'});
  assert.equal(cli.status,0,cli.stderr);assert.equal(JSON.parse(cli.stdout).staleLockIgnored,true);assert.doesNotMatch(cli.stdout+cli.stderr,/복구시험별/);
  const usage=spawnSync(process.execPath,['scripts/pet-backup.mjs','restore-snapshot','--app',f.app,'--snapshot',name,'--to',path.join(f.dir,'x'),'--confirm-closed','--stale-lock-ok'],{encoding:'utf8'});
  assert.equal(usage.status,1);assert.match(usage.stderr,/^USAGE: /m);
  const without=spawnSync(process.execPath,['scripts/pet-backup.mjs','backup','--app',f.app,'--to',path.join(f.dir,'cli-refused'),'--confirm-closed'],{encoding:'utf8'});
  assert.equal(without.status,1);assert.match(without.stderr,/^PROFILE_LOCK_PRESENT: .*--stale-lock-ok/m);assert.ok(!fs.existsSync(path.join(f.dir,'cli-refused')));
});

test('unknown state, external appearance, SQLite sidecars and links are never silently omitted', () => {
  const f=fixture();
  // The app's diagnostics file and its one rotated predecessor are known root entries: excluded, never refused.
  for(const file of ['pet-diagnostics.log','pet-diagnostics.1.log'])fs.writeFileSync(path.join(f.data,file),'synthetic event line\n');
  const diag=backupApplication({app:f.app,to:path.join(f.dir,'diag-backup'),confirmClosed:true});
  const excluded=JSON.parse(fs.readFileSync(path.join(diag.backup,'manifest.json'))).excluded;
  for(const file of ['pet-diagnostics.log','pet-diagnostics.1.log']){assert.ok(excluded.includes(file),file);assert.ok(!fs.existsSync(path.join(diag.backup,'data',file)),file);fs.unlinkSync(path.join(f.data,file));}
  for(const file of ['unknown.json','appearance.json','SingletonLock','pet/pet.sqlite3-wal','pet/pet.sqlite3-shm','pet/pet.sqlite3-journal']) {
    fs.writeFileSync(path.join(f.data,file),'preserve');const before=allBytes(f.dir);
    assert.throws(()=>save(f));assert.deepEqual(allBytes(f.dir),before);fs.unlinkSync(path.join(f.data,file));
  }
  const data=fs.readFileSync(path.join(f.data,stores[0][0]));fs.unlinkSync(path.join(f.data,stores[0][0]));
  const outside=path.join(f.dir,'outside.sqlite3');fs.writeFileSync(outside,data);fs.symlinkSync(outside,path.join(f.data,stores[0][0]));
  const before=allBytes(f.dir);assert.throws(()=>save(f),/REGULAR_FILE_REQUIRED/);assert.deepEqual(allBytes(f.dir),before);
});

test('manifest, data, or appearance damage rejects restore without touching the backup or original', () => {
  const f=fixture();save(f);
  for(const damage of ['manifest-null','manifest-version','manifest-path','missing-db','altered-db','altered-art','incomplete']) {
    const b=path.join(f.dir,damage);copy(f.backup,b);const m=path.join(b,'manifest.json');
    if(damage==='manifest-null')fs.writeFileSync(m,'null');
    if(damage==='manifest-version'){const v=JSON.parse(fs.readFileSync(m));v.version=999;fs.writeFileSync(m,JSON.stringify(v));}
    if(damage==='manifest-path'){const v=JSON.parse(fs.readFileSync(m));v.profileFiles['../../escape']='x';fs.writeFileSync(m,JSON.stringify(v));}
    if(damage==='missing-db')fs.unlinkSync(path.join(b,'data',stores[3][0]));
    if(damage==='altered-db'){const db=new DatabaseSync(path.join(b,'data',stores[1][0]));try{db.exec("UPDATE timers SET title='synthetic altered'")}finally{db.close()}}
    if(damage==='altered-art')fs.appendFileSync(path.join(b,'Jarvis Pet.app/Contents/Resources/app/dist/src/renderer/retained-appearance.png'),'altered');
    if(damage==='incomplete')fs.writeFileSync(path.join(b,'INCOMPLETE'),'interrupted');
    const before=allBytes(f.dir);assert.throws(()=>restoreApplication({backup:b,to:b+'-restore'}));assert.deepEqual(allBytes(f.dir),before);
  }
});

test('an app built before 2026-10-23 (launcher without the JARVIS_PET_USERDATA line) is still backed up, verified and restored', () => {
  const f=fixture(), launch=path.join(f.payload,'launch.cjs');
  const legacy=installedLauncher(f.data).replace('process.env.JARVIS_PET_USERDATA = directory;\n','');
  assert.notEqual(legacy, installedLauncher(f.data), 'the legacy variant really differs');
  assert.ok(acceptedLaunchers(f.data).includes(legacy));
  fs.writeFileSync(launch, legacy); sign(f.app);
  assert.equal(inspectApplication(f.app).data, fs.realpathSync(f.data));
  save(f);
  const checked=verifyBackup(f.backup); assert.equal(Object.keys(checked.manifest.profileFiles).length>0, true);
  const r=restoreApplication({ backup: f.backup, to: f.restored });
  assert.ok(fs.existsSync(path.join(r.app,'Contents/Resources/app/launch.cjs')));
  // The restored copy gets the current template; the original app is untouched.
  assert.equal(fs.readFileSync(launch,'utf8'), legacy);
});

test('unsupported launcher and external application links stop before profile access or copying', () => {
  const f=fixture(), launch=path.join(f.payload,'launch.cjs'),original=fs.readFileSync(launch);
  fs.writeFileSync(launch,original+'\n// unknown external appearance setup\n');sign(f.app);
  const before=allBytes(f.dir);assert.throws(()=>save(f),/UNSUPPORTED_LAUNCHER/);assert.deepEqual(allBytes(f.dir),before);
  fs.writeFileSync(launch,original);fs.symlinkSync(f.data,path.join(f.payload,'external'));sign(f.app);
  const after=allBytes(f.dir);
  assert.throws(()=>inventory(f.app),/EXTERNAL_APP_LINK/);
  assert.throws(()=>save(f),/APP_SIGNATURE_INVALID|EXTERNAL_APP_LINK/);assert.deepEqual(allBytes(f.dir),after);
});

test('CLI failures do not leak SQLite rows, private names, SQL or full stack traces', () => {
  const f=fixture();fs.writeFileSync(path.join(f.data,'pet/pet.sqlite3'),'PRIVATE_SYNTHETIC_SENTINEL');
  const result=spawnSync(process.execPath,['scripts/pet-backup.mjs','backup','--app',f.app,'--to',f.backup,'--confirm-closed'],{encoding:'utf8'});
  assert.equal(result.status,1);assert.doesNotMatch(result.stdout+result.stderr,/PRIVATE_SYNTHETIC_SENTINEL|복구시험별|\n\s+at /);
  assert.ok(!fs.existsSync(f.backup));
});

test('an interrupted copy marks only the new target incomplete and preserves both inputs', t => {
  const f=fixture();save(f);const original=allBytes(f.data),app=inventory(f.app),saved=allBytes(f.backup);
  const nativeFs=require('node:fs'),originalCopy=nativeFs.copyFileSync;
  for(const operation of ['backup','restore']) {
    const to=path.join(f.dir,operation+'-interrupted');let count=0;
    const injected=t.mock.method(nativeFs,'copyFileSync',(...args)=>{if(++count===2)throw new Error('SYNTHETIC_COPY_FAILURE');return originalCopy(...args);});
    syncBuiltinESMExports();
    try {assert.throws(()=>operation==='backup'?backupApplication({app:f.app,to,confirmClosed:true}):restoreApplication({backup:f.backup,to}),/SYNTHETIC_COPY_FAILURE/);}
    finally {injected.mock.restore();syncBuiltinESMExports();}
    assert.ok(fs.existsSync(path.join(to,'INCOMPLETE')));assert.throws(()=>verifyBackup(to),/BACKUP_INCOMPLETE/);
    assert.deepEqual(allBytes(f.data),original);assert.deepEqual(inventory(f.app),app);assert.deepEqual(allBytes(f.backup),saved);
  }
});

test('failed signing leaves a marked new restore and preserves the archived app and source', t => {
  const f=fixture();save(f);const data=allBytes(f.data),app=inventory(f.app),backup=allBytes(f.backup);
  const childProcess=require('node:child_process'),originalSpawn=childProcess.spawnSync;
  const injected=t.mock.method(childProcess,'spawnSync',(binary,args,options)=>
    binary==='/usr/bin/codesign'&&args.includes('--force')?{status:1,stdout:'',stderr:'synthetic failure'}:originalSpawn(binary,args,options));
  syncBuiltinESMExports();
  try {assert.throws(()=>restoreApplication({backup:f.backup,to:f.restored}),/RESTORED_APP_SIGN_FAILED/);}
  finally {injected.mock.restore();syncBuiltinESMExports();}
  assert.ok(fs.existsSync(path.join(f.restored,'INCOMPLETE')));
  assert.deepEqual(allBytes(f.data),data);assert.deepEqual(inventory(f.app),app);assert.deepEqual(allBytes(f.backup),backup);
});

test('public CLI backs up, verifies and restores without leaking the pet or task contents', () => {
  const f=fixture();
  for(const args of [
    ['inspect','--app',f.app],
    ['backup','--app',f.app,'--to',f.backup,'--confirm-closed'],
    ['verify','--backup',f.backup],
    ['restore','--backup',f.backup,'--to',f.restored],
  ]) {
    const r=spawnSync(process.execPath,['scripts/pet-backup.mjs',...args],{encoding:'utf8'});
    assert.equal(r.status,0,r.stderr);assert.doesNotMatch(r.stdout,/복구시험별|합성 종료 중|timer-future/);
    assert.ok(JSON.parse(r.stdout));
  }
  assert.deepEqual(readProfile(path.join(f.restored,'data')),readProfile(f.data));
});

// Package a synthetic Electron bundle bound to `data`. Packaged Electron ignores an alternate
// script argument, so a test-only hook is installed IN this bundle before starting it: its
// normal launcher still performs the real path binding and no visible app can start by mistake.
async function realBundle(data) {
  const {packageMac}=await import('../scripts/package-mac.mjs');
  const packaged=packageMac({existingDataDirectory:data});
  fs.copyFileSync(path.resolve('tests/fixtures/manual-backup-app-check.cjs'),path.join(packaged.payload,'manual-check.cjs'));
  const entry=path.join(packaged.payload,'dist/src/main/index.js');
  fs.writeFileSync(entry,"require('../../../manual-check.cjs');\n"+fs.readFileSync(entry,'utf8'));
  const renderer=path.join(packaged.payload,'dist/src/renderer');
  fs.copyFileSync(process.env.MANUAL_BACKUP_ASSET,path.join(renderer,'retained-appearance.png'));
  const html=path.join(renderer,'index.html');fs.writeFileSync(html,fs.readFileSync(html,'utf8').replace('</body>','<img id="backup-art" alt="" src="retained-appearance.png" width="1" height="1" hidden></body>'));sign(packaged.bundle);
  return packaged;
}
function launchHidden(dir,now,app,data,label) {
  const info=inspectApplication(app);
  const env={...process.env,MANUAL_BACKUP_EXPECTED_DATA:data,MANUAL_BACKUP_TIME:String(now)};delete env.ELECTRON_RUN_AS_NODE;
  const r=spawnSync(info.executable,[],{encoding:'utf8',env,timeout:25000});
  fs.writeFileSync(path.join(dir,label+'.stdout.log'),r.stdout??'',{flag:'wx'});fs.writeFileSync(path.join(dir,label+'.stderr.log'),r.stderr??'',{flag:'wx'});
  assert.equal(r.error,undefined);assert.equal(r.status,0, r.stderr);
  assert.match(r.stdout,/MANUAL_APP_READY/);assert.match(r.stdout,/MANUAL_APP_CLEAN_EXIT/);
}
function readSessionProfile(dir,directory) {
  // The old synthetic reader intentionally rejects Chromium caches. Read its
  // DB-only private copy; keep the actual packaged-session tree untouched.
  const scratch=fs.mkdtempSync(path.join(dir,'read-'));
  for(const folder of ['pet','assistant'])copy(path.join(directory,folder),path.join(scratch,folder));
  return readProfile(scratch);
}

test('real Electron bundle restores same pet and bundled appearance, runs twice from new data path without registration', desktopTest, async () => {
  const dir=fs.mkdtempSync(path.join(root,'real-bundle-')),data=path.join(dir,'source-data');fs.mkdirSync(data);
  const now=seedProfile(data);
  const packaged=await realBundle(data);
  const launch=(app,data,label)=>launchHidden(dir,now,app,data,label);
  launch(packaged.bundle,data,'source');const before=readSessionProfile(dir,data);
  const sourceData=allBytes(data),sourceApp=inventory(packaged.bundle),backup=path.join(dir,'backup');
  backupApplication({app:packaged.bundle,to:backup,confirmClosed:true});const saved=inventory(backup);
  const restored=restoreApplication({backup,to:path.join(dir,'restored')});assert.deepEqual(readProfile(restored.data),before);
  launch(restored.app,restored.data,'restored-first');const first=readSessionProfile(dir,restored.data);
  launch(restored.app,restored.data,'restored-second');assert.deepEqual(readSessionProfile(dir,restored.data),first);
  assert.deepEqual(first.pet,before.pet);assert.deepEqual(first.care,before.care);
  assert.deepEqual(first.followups,before.followups);assert.deepEqual(first.timers,before.timers);assert.deepEqual(first.schedules,before.schedules);
  assert.deepEqual(inventory(backup),saved);assert.deepEqual(allBytes(data),sourceData);assert.deepEqual(inventory(packaged.bundle),sourceApp);
  assert.equal(await new NotificationIntroduction(restored.data).claim(() => true, async () => 'not-determined'), true);
  seedCalendar(restored.data);
  const diagnostic = path.join(restored.data, 'pet-diagnostics.log');
  const beforeQuit = fs.readFileSync(diagnostic, 'utf8');
  launch(restored.app, restored.data, 'restored-with-introductions');
  const quitDiagnostics = fs.readFileSync(diagnostic, 'utf8').slice(beforeQuit.length);
  assert.match(quitDiagnostics, /snapshot_created_quit/);
  assert.doesNotMatch(quitDiagnostics, /snapshot_failed_quit/);
  const snapshot = listSnapshots(restored.app).find(entry => entry.reason === 'quit' && entry.restorable &&
    fs.existsSync(path.join(restored.data, 'snapshots', entry.name, NOTIFICATION_INTRODUCTION_MARKER)));
  assert.ok(snapshot);
  const fromQuit = restoreSnapshot({ app: restored.app, snapshot: snapshot.name, to: path.join(dir, 'from-quit'), confirmClosed: true });
  assert.equal(fs.statSync(path.join(fromQuit.data, NOTIFICATION_INTRODUCTION_MARKER)).size, 0);
});

test('real Electron bundle without a memo board restores and starts twice without creating a memo store', desktopTest, async () => {
  const dir=fs.mkdtempSync(path.join(root,'real-no-memo-')),data=path.join(dir,'source-data');fs.mkdirSync(data);
  const now=seedProfile(data);fs.unlinkSync(path.join(data,'assistant/memos.sqlite3'));
  const packaged=await realBundle(data),before=readProfile(data),sourceData=allBytes(data),sourceApp=inventory(packaged.bundle);
  const backup=path.join(dir,'backup');backupApplication({app:packaged.bundle,to:backup,confirmClosed:true});
  const saved=inventory(backup),restored=restoreApplication({backup,to:path.join(dir,'restored')});
  assert.deepEqual(readProfile(restored.data),before);
  launchHidden(dir,now,restored.app,restored.data,'without-memo-first');
  const first=readSessionProfile(dir,restored.data);assert.equal(first.memos,null);assert.deepEqual(first.pet,before.pet);
  launchHidden(dir,now,restored.app,restored.data,'without-memo-second');
  assert.deepEqual(readSessionProfile(dir,restored.data),first);
  assert.equal(fs.existsSync(path.join(restored.data,'assistant/memos.sqlite3')),false);
  assert.deepEqual(inventory(backup),saved);assert.deepEqual(allBytes(data),sourceData);assert.deepEqual(inventory(packaged.bundle),sourceApp);
});

test('real Electron bundle: the pre-upgrade snapshot of a format-1 schedule store restores to a new copy the hidden app converts as the same pet', desktopTest, async () => {
  const dir=fs.mkdtempSync(path.join(root,'real-snapshot-')),data=path.join(dir,'source-data');fs.mkdirSync(data);
  const now=seedProfile(data),schedules='assistant/schedules.sqlite3';
  useFormat(data,schedules,1);
  const packaged=await realBundle(data);
  // First start: the app keeps a pre-upgrade snapshot, converts the store, and leaves a quit snapshot.
  launchHidden(dir,now,packaged.bundle,data,'source');
  assert.equal(readFormat(path.join(data,schedules)),3);
  const converted=readSessionProfile(dir,data);
  assert.ok(converted.schedules.some(row=>row.id==='old-v1'));
  const pre=listSnapshots(packaged.bundle).find(s=>s.reason==='pre-upgrade');
  assert.ok(pre?.restorable);assert.equal(pre.formats[schedules],1);assert.equal(pre.olderFormat,true);
  const sourceData=allBytes(data),sourceApp=inventory(packaged.bundle);
  const r=spawnSync(process.execPath,['scripts/pet-backup.mjs','restore-snapshot','--app',packaged.bundle,'--snapshot',pre.name,'--to',path.join(dir,'restored'),'--confirm-closed'],{encoding:'utf8'});
  assert.equal(r.status,0,r.stderr);assert.doesNotMatch(r.stdout,/복구시험별|합성 형식1 일정|합성 종료 중/);
  const result=JSON.parse(r.stdout);assert.equal(result.olderFormat,true);assert.match(result.notice,/처음 열 때 앱이 형식을 변환/);
  assert.equal(readFormat(path.join(result.data,schedules)),1);
  launchHidden(dir,now,result.app,result.data,'restored');
  assert.equal(readFormat(path.join(result.data,schedules)),3);
  assert.ok(extraFiles(result.data).some(rel=>upgradeCopyFormat(rel)===1&&rel.startsWith(schedules)));
  const reopened=readSessionProfile(dir,result.data);
  for(const key of ['pet','lifecycle','care','experiences','socialExperiences','schedules','timers','followups'])assert.deepEqual(reopened[key],converted[key],key);
  assert.deepEqual(allBytes(data),sourceData);assert.deepEqual(inventory(packaged.bundle),sourceApp);
});


test('date-only tasks with checklists survive backup and snapshot restoration; older stores and malformed rows are safe',()=>{
 const f=fixture(), board='assistant/tasks.sqlite3';
 const repository=TaskRepository.open(f.data);
 try {
  const [row]=repository.all();
  assert.equal(row.checklist,undefined);
  assert.equal(repository.update({...row,checklist:[
   {id:'check-1',text:'가방 챙기기',done:true},
   {id:'check-2',text:'장비 정리하기',done:false},
  ]},row),true);
 } finally {repository.close();}
 const expected=readProfile(f.data).tasks; assert.equal(expected.length,1);
 save(f);assert.ok(verifyBackup(f.backup).manifest.profileFiles[board]);
 const restored=restoreApplication({backup:f.backup,to:f.restored});assert.deepEqual(readProfile(restored.data).tasks,expected);
 const name=createSnapshot(f.data,'quit',f.now,'0.1.0');
 const result=restoreSnapshot({app:f.app,snapshot:name,to:path.join(f.dir,'task-snapshot'),confirmClosed:true});assert.deepEqual(readProfile(result.data).tasks,expected);
 const old=fixture();fs.unlinkSync(path.join(old.data,board));save(old);assert.equal(verifyBackup(old.backup).manifest.profileFiles[board],undefined);
 assert.equal(readProfile(restoreApplication({backup:old.backup,to:old.restored}).data).tasks,null);
 for (const invalid of ['{}', JSON.stringify({
  ...expected[0], checklist: [{id:'duplicate',text:'첫 항목',done:false},{id:'duplicate',text:'다른 항목',done:true}],
 })]) {
  const broken=fixture();const db=new DatabaseSync(path.join(broken.data,board));
  try{db.prepare('UPDATE tasks SET document=?').run(invalid);}finally{db.close();}
  const before=allBytes(broken.dir);
  assert.throws(()=>save(broken),/INVALID_TASK_RECORDS/);assert.deepEqual(allBytes(broken.dir),before);
 }
});


test('pre-task restored launchers retain their exact old file lists',()=>{
 const data=path.join(root,'pre-task-data');
 const oldFiles=JSON.stringify(stores.filter(([file])=>file!=='assistant/tasks.sqlite3' && file!==CALENDAR_STORE_FILE).map(([file])=>file));
 const oldOptional=JSON.stringify(['assistant/memos.sqlite3']);
 const previous=restoredLauncher(data).replace(JSON.stringify(stores.map(([file])=>file)),oldFiles)
   .replace(JSON.stringify(stores.filter(([, , , , , p])=>p==='optional').map(([file])=>file)),oldOptional);
 assert.notEqual(previous,restoredLauncher(data));assert.ok(acceptedLaunchers(data).includes(previous));
 assert.ok(acceptedLaunchers(data).includes(previous.replace('process.env.JARVIS_PET_USERDATA = directory;\n','')));
});

test('source backup and packaged helper accept prior single links and preserve new link bundles and calendar state', async () => {
  const previous = process.env.MANUAL_BACKUP_PREVIOUS_PROJECT;
  const priorCore = previous ? await import(pathToFileURL(path.join(previous, 'scripts/lib/manual-backup.mjs')).href) : null;
  const priorSeed = previous ? require(path.join(previous, 'dist/tests/fixtures/backup-seed.js')).seedProfile : seedProfile;
  const old = fixture(priorSeed, priorCore?.installedLauncher);
  const oldDb = new DatabaseSync(path.join(old.data, 'assistant/schedules.sqlite3'));
  try {
    oldDb.exec('DROP TABLE IF EXISTS schedule_link_bundles');
    oldDb.prepare("INSERT INTO schedule_pages VALUES ('schedule', 'alarm-future', 'https://example.test/old')").run();
  } finally { oldDb.close(); }
  const tasks = new DatabaseSync(path.join(old.data, 'assistant/tasks.sqlite3'));
  try {
    tasks.exec(`UPDATE tasks SET document=json_set(document, '$.appPath', '/Applications/Old Test.app')`);
  } finally { tasks.close(); }

  const next = fixture();
  const priorCalendar = previous && path.join(previous, 'dist/src/storage/apple-calendar-repository.js');
  seedCalendar(next.data, priorCalendar && fs.existsSync(priorCalendar)
    ? require(priorCalendar).AppleCalendarRepository : AppleCalendarRepository);
  const bundle = JSON.stringify({ version: '00000000-0000-4000-8000-000000000001',
    links: [{kind:'web',url:'https://example.test/new'}, {kind:'app',stored:'/Applications/Test.app'}] });
  const schedules = new ScheduleRepository(next.data);
  try {
    assert.ok(schedules.setBundle(schedules.oneTime('alarm-future'), bundle, { bundle:null, url:null, appLink:null }));
  } finally { schedules.close(); }
  const board = TaskRepository.open(next.data);
  try {
    const [row] = board.all();
    assert.ok(board.update({ ...row, linkBundle: bundle }, row));
  } finally { board.close(); }

  const payload = path.join(root, 'helper-payload');
  writeBackupHelperPayload(payload);
  const packaged = await import(pathToFileURL(path.join(payload, 'scripts/lib/manual-backup.mjs')).href);
  assert.equal(fs.readdirSync(path.join(payload, 'src/shared')).some(file => file.endsWith('.ts')), false);
  assert.equal(fs.existsSync(path.join(payload, 'src/storage/schedule-repository.js')), false);
  const current = fixture();
  seedCalendar(current.data);
  assert.equal(await new NotificationIntroduction(current.data).claim(() => true, async () => 'not-determined'), true);
  const currentBackup = path.join(current.dir, 'helper-backup');
  packaged.backupApplication({ app: current.app, to: currentBackup, confirmClosed: true });
  assert.equal(verifyBackup(currentBackup).manifest.profileFiles[NOTIFICATION_INTRODUCTION_MARKER],
    digest(path.join(current.data, NOTIFICATION_INTRODUCTION_MARKER)));
  const quit = createSnapshot(current.data, 'quit', current.now, '0.1.0');
  for (const { data } of [
    restoreApplication({ backup: currentBackup, to: current.restored }),
    packaged.restoreSnapshot({ app: current.app, snapshot: quit, to: path.join(current.dir, 'from-quit'), confirmClosed: true }),
  ]) {
    assert.equal(fs.statSync(path.join(data, NOTIFICATION_INTRODUCTION_MARKER)).size, 0);
    assert.equal(await new NotificationIntroduction(data).claim(() => true, async () => assert.fail('marker must suppress rechecking')), false);
    const db = new DatabaseSync(path.join(data, CALENDAR_STORE_FILE), { readOnly: true });
    try { assert.equal(db.prepare('SELECT id FROM introduction').get().id, 1); } finally { db.close(); }
  }
  const quitMarker = path.join(current.data, 'snapshots', quit, NOTIFICATION_INTRODUCTION_MARKER);
  fs.unlinkSync(quitMarker);
  assert.throws(() => packaged.restoreSnapshot({ app: current.app, snapshot: quit,
    to: path.join(current.dir, 'damaged-quit'), confirmClosed: true }), /SNAPSHOT_INCOMPLETE/);
  for (const f of [old, next]) {
    const before = allBytes(f.data);
    const appBefore = allBytes(f.app);
    if (f === old && priorCore) {
      const backup = path.join(f.dir, 'previous-backup');
      priorCore.backupApplication({ app:f.app, to:backup, confirmClosed:true });
      assert.ok(packaged.verifyBackup(backup));
      const restored = priorCore.restoreApplication({ backup, to:path.join(f.dir, 'previous-restored') });
      assert.deepEqual(allBytes(restored.data), before);
      assert.equal(inspectApplication(restored.app).data, restored.data);
      backupApplication({ app: restored.app, to: path.join(f.dir, 'backup-old-restore'), confirmClosed: true });
    }
    save(f);
    assert.ok(packaged.verifyBackup(f.backup));
    const fromSource = packaged.restoreApplication({ backup:f.backup, to:f.restored });
    assert.deepEqual(allBytes(fromSource.data), before);
    const backup = path.join(f.dir, 'helper-backup');
    packaged.backupApplication({ app:f.app, to:backup, confirmClosed:true });
    assert.ok(verifyBackup(backup));
    const fromHelper = restoreApplication({ backup, to:path.join(f.dir, 'helper-restored') });
    assert.deepEqual(allBytes(fromHelper.data), before);
    assert.deepEqual(allBytes(f.data), before);
    assert.deepEqual(allBytes(f.app), appBefore);
    if (f === old && priorCore) {
      const priorSnapshots = require(path.join(previous, 'dist/src/storage/snapshots.js'));
      const snapshot = priorSnapshots.createSnapshot(f.data, 'quit', f.now, '0.1.0');
      assert.ok(packaged.listSnapshots(f.app).some(entry => entry.name === snapshot && entry.restorable));
      const fromPriorSnapshot = restoreSnapshot({ app: f.app, snapshot, to: path.join(f.dir, 'restore-old-snapshot'), confirmClosed: true });
      assert.equal(fs.existsSync(path.join(fromPriorSnapshot.data, CALENDAR_STORE_FILE)), false);
    }
  }

  for (const [index, [file, sql, error]] of [
    ['schedules', "UPDATE schedule_link_bundles SET document='[]'", /INVALID_SCHEDULE_RECORDS/],
    ['schedules', `ALTER TABLE recurrences DROP COLUMN short_month;
      ALTER TABLE recurrences ADD COLUMN short_month TEXT;
      INSERT INTO recurrences VALUES ('bad-month', 'reminder', '합성 알림', '', 18, 0, '매달 31일',
        'Asia/Seoul', 1000, 'active', 31, NULL)`, /INVALID_SCHEDULE_RECORDS/],
    ['tasks', "UPDATE tasks SET document=json_set(document, '$.linkBundle', '[]')", /INVALID_TASK_RECORDS/],
  ].entries()) {
    const data = path.join(next.dir, `broken-${file}-${index}`);
    copy(next.data, data);
    const db = new DatabaseSync(path.join(data, 'assistant', file + '.sqlite3'));
    try { db.exec(sql); } finally { db.close(); }
    const before = allBytes(data);
    assert.throws(() => packaged.validateProfile(data), error);
    assert.deepEqual(allBytes(data), before);
  }
});

test('calendar storage rejects a foreign zero-header SQLite layout and refuses sidecars', () => {
  const f = fixture();
  const file = path.join(f.data, CALENDAR_STORE_FILE);
  const db = new DatabaseSync(file);
  try {
    db.exec(`CREATE TABLE connection(id INTEGER PRIMARY KEY, target TEXT NOT NULL) STRICT;
      CREATE TABLE deliveries(key TEXT PRIMARY KEY, payload TEXT NOT NULL, state INTEGER NOT NULL) STRICT;`);
  } finally { db.close(); }
  const before = allBytes(f.dir);
  assert.throws(() => save(f), /UNSUPPORTED_STORE_FORMAT/);
  assert.deepEqual(allBytes(f.dir), before);
  assert.throws(() => createSnapshot(f.data, 'quit', f.now, '0.1.0'), /SNAPSHOT_VERIFY_FAILED/);
  assert.deepEqual(fs.readdirSync(path.join(f.data, 'snapshots')), []);

  fs.unlinkSync(file);
  seedCalendar(f.data);
  const currentDb = new DatabaseSync(file);
  try { currentDb.exec('DROP TABLE introduction; CREATE TABLE introduction(id INTEGER PRIMARY KEY) STRICT'); }
  finally { currentDb.close(); }
  assert.throws(() => save(f), /UNSUPPORTED_STORE_FORMAT/);
  assert.throws(() => createSnapshot(f.data, 'quit', f.now, '0.1.0'), /SNAPSHOT_VERIFY_FAILED/);
  fs.writeFileSync(file + '-wal', 'synthetic sidecar');
  const withSidecar = allBytes(f.dir);
  assert.throws(() => save(f), /UNKNOWN_STORE_FILE_OR_SIDECAR/);
  assert.deepEqual(allBytes(f.dir), withSidecar);
});

test('notification introduction accepts only its expected empty regular file', () => {
  const f = fixture();
  const marker = path.join(f.data, NOTIFICATION_INTRODUCTION_MARKER);
  fs.writeFileSync(marker, 'synthetic unexpected content');
  assert.throws(() => save(f), /INVALID_NOTIFICATION_MARKER/);
  assert.throws(() => createSnapshot(f.data, 'quit', f.now, '0.1.0'), /SNAPSHOT_VERIFY_FAILED/);
  fs.unlinkSync(marker);
  fs.symlinkSync(path.join(f.data, 'absent'), marker);
  assert.throws(() => save(f), /REGULAR_FILE_REQUIRED/);
  assert.throws(() => createSnapshot(f.data, 'quit', f.now, '0.1.0'), /SNAPSHOT_VERIFY_FAILED/);
  assert.deepEqual(fs.readdirSync(path.join(f.data, 'snapshots')), []);
});

test('monthly short-month choices survive a manual backup and the automatic snapshot restore', () => {
  const f = fixture();
  const now = Date.UTC(2027, 1, 1);
  const service = new ReminderService(new ScheduleRepository(f.data), () => now, undefined, () => {}, { child: () => true });
  try {
    for (const policy of ['skip', 'last-day']) {
      assert.equal(service.preview(policy, '매월 31일 18:00 소모품 확인 알려줘').shortMonthDay, 31);
      assert.ok(service.chooseShortMonth(policy, policy).ok);
      assert.ok(service.confirm(policy).ok);
    }
  } finally { service.dispose(); }
  save(f);
  const backup = restoreApplication({ backup: f.backup, to: f.restored });
  const name = createSnapshot(f.data, 'quit', now, '0.1.0');
  const snapshot = restoreSnapshot({ app: f.app, snapshot: name, to: path.join(f.dir, 'monthly-snapshot'), confirmClosed: true });
  for (const { data } of [backup, snapshot]) {
    const store = new ScheduleRepository(data);
    try {
      assert.deepEqual(store.recurrences().map(rule => [rule.dayOfMonth, rule.shortMonth]), [[31, 'last-day'], [31, 'skip']]);
      assert.deepEqual(store.all().filter(row => row.recurrence).map(row => [row.recurrence.id, row.localDateTime]), [
        ['last-day', '2027-02-28 18:00'], ['skip', '2027-03-31 18:00'],
      ]);
    } finally { store.close(); }
  }
});

test('birth color survives child growth and manual and automatic backup restores', () => {
  const f = fixture();
  const options = { namePolicy: { trim: true, maxCodePoints: 20 } };
  const lifecycle = new LifecycleRepository(f.data, options);
  const born = lifecycle.read(); lifecycle.close();
  assert.ok(born.birthColor);
  const now = f.now + 22 * 86400000;
  const growth = new GrowthRepository(f.data, () => now);
  assert.ok(growth.prepareIfReady()?.readyAtMs);
  const child = growth.becomeChild();
  growth.close();
  assert.equal(child.stage, 'child');

  save(f);
  verifyBackup(f.backup);
  const backup = restoreApplication({ backup: f.backup, to: f.restored });
  const name = createSnapshot(f.data, 'quit', now, '0.1.0');
  const snapshot = restoreSnapshot({ app: f.app, snapshot: name, to: path.join(f.dir, 'birth-color-snapshot'), confirmClosed: true });
  for (const { data } of [backup, snapshot]) {
    const restoredLife = new LifecycleRepository(data, options);
    const restoredGrowth = new GrowthRepository(data);
    try {
      assert.deepEqual(restoredLife.read(), born);
      assert.deepEqual(restoredGrowth.read(), child);
    } finally { restoredLife.close(); restoredGrowth.close(); }
  }
});

test('birth color, adult stage and preparation answers survive manual and automatic backup restores', () => {
  const f = fixture();
  let now = f.now + 22 * 86400000;
  const growth = new GrowthRepository(f.data, () => now);
  const lifecycleOptions = { namePolicy: { trim: true, maxCodePoints: 20 } };
  const lifecycle = new LifecycleRepository(f.data, lifecycleOptions);
  const born = lifecycle.read(); lifecycle.close();
  assert.ok(born.birthColor);
  growth.prepareIfReady();
  growth.becomeChild();
  now += 14 * 86400000;
  growth.inviteAdult();
  growth.becomeAdult();
  assert.ok(growth.reservePreparationOffer('2026-11-15'));
  const adult = growth.read();
  growth.close();
  const tasks = TaskRepository.open(f.data);
  const [row] = tasks.all();
  const linked = { ...row, preparationScheduleId: 'reminder-future', answeredPreparationScheduleIds: ['reminder-future'] };
  assert.ok(tasks.update(linked, row));
  tasks.close();
  save(f);
  verifyBackup(f.backup);
  const backup = restoreApplication({ backup: f.backup, to: f.restored });
  const name = createSnapshot(f.data, 'quit', now, '0.1.0');
  const snapshot = restoreSnapshot({ app: f.app, snapshot: name, to: path.join(f.dir, 'growth-snapshot'), confirmClosed: true });
  for (const { data } of [backup, snapshot]) {
    const restoredLife = new LifecycleRepository(data, lifecycleOptions);
    const restoredGrowth = new GrowthRepository(data);
    const restoredTasks = TaskRepository.open(data);
    try {
      assert.deepEqual(restoredLife.read(), born);
      assert.deepEqual(restoredGrowth.read(), adult);
      assert.deepEqual(restoredTasks.find(row.id), linked);
    } finally { restoredLife.close(); restoredGrowth.close(); restoredTasks.close(); }
  }
});

test('backup and snapshot restore reject the same incomplete monthly rule as the app', () => {
  const f = fixture();
  const db = new DatabaseSync(path.join(f.data, 'assistant/schedules.sqlite3'));
  try {
    // Simulate a structurally weakened database where integrity_check cannot detect the missing policy.
    db.exec(`ALTER TABLE recurrences DROP COLUMN short_month;
      ALTER TABLE recurrences ADD COLUMN short_month TEXT;
      INSERT INTO recurrences VALUES ('bad-month', 'reminder', '합성 알림', '', 18, 0, '매달 31일',
        'Asia/Seoul', 1000, 'active', 31, NULL)`);
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  } finally { db.close(); }
  const before = allBytes(f.data);
  assert.throws(() => new ScheduleRepository(f.data), /SCHEDULE_STORAGE_INVALID/);
  assert.throws(() => save(f), /INVALID_SCHEDULE_RECORDS/);
  assert.equal(fs.existsSync(f.backup), false);
  assert.deepEqual(allBytes(f.data), before);
  const name = createSnapshot(f.data, 'quit', f.now, '0.1.0');
  assert.deepEqual(listSnapshots(f.app), [{ name, restorable: false, problem: 'INVALID_SCHEDULE_RECORDS' }]);
  assert.throws(() => restoreSnapshot({ app: f.app, snapshot: name, to: f.restored, confirmClosed: true }), /INVALID_SCHEDULE_RECORDS/);
  assert.equal(fs.existsSync(f.restored), false);
});
