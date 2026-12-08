// Public releases only. Never launches an app, opens writable stores, downloads,
// follows profile links, changes permissions/settings, or removes old backups.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { STORE_FORMATS, CALENDAR_STORE_FILE, hasCalendarStoreSchema } = require('../../dist/src/storage/store-formats.js');

const bundleId = 'io.github.soulj-k.nubidal';
const fail = code => { throw new Error(code); };
const exists = file => { try { fs.lstatSync(file); return true; } catch (e) { if (e.code !== 'ENOENT') throw e; return false; } };
const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const within = (root, file) => { const r = path.relative(root, file); return r === '' || (!path.isAbsolute(r) && r !== '..' && !r.startsWith('../')); };
function command(binary, args, code) {
  const r = spawnSync(binary, args, { encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024 });
  if (r.error || r.signal || r.status !== 0) fail(code);
  return r.stdout.trim();
}
function plain(file, kind) {
  const s = fs.lstatSync(file);
  if (s.isSymbolicLink() || !(kind === 'directory' ? s.isDirectory() : s.isFile())) fail('UNSAFE_PATH');
}
function directory(file) {
  if (!path.isAbsolute(file)) fail('ABSOLUTE_PATH_REQUIRED');
  // Reject a link in any parent, including dangling links. /var -> /private/var
  // is intentionally resolved by callers constructing isolated test roots.
  let at = path.parse(file).root;
  for (const part of file.slice(at.length).split(path.sep).filter(Boolean)) { at = path.join(at, part); plain(at, 'directory'); }
  return file;
}
function version(text) {
  if (typeof text !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(text)) fail('VERSION_UNSUPPORTED');
  const numbers = text.split('.').map(Number);
  if (!numbers.every(Number.isSafeInteger)) fail('VERSION_UNSUPPORTED');
  return numbers;
}
function compareVersions(a, b) {
  const aa = version(a), bb = version(b);
  for (let i = 0; i < aa.length; i++) if (aa[i] !== bb[i]) return Math.sign(aa[i] - bb[i]);
  return 0;
}
function launcher() {
  return `const { app } = require('electron');
const path = require('node:path');
// Resolve on the recipient's Mac; no build-machine path or existing pet is bundled.
const directory = path.join(app.getPath('appData'), 'Nubidal', 'data');
app.setPath('userData', directory);
app.setPath('sessionData', directory);
process.env.JARVIS_PET_USERDATA = directory;
require('./dist/src/main/index.js');
`;
}
function inspectApp(app) {
  directory(app);
  const info = path.join(app, 'Contents/Info.plist'); plain(info, 'file');
  const get = key => command('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', info], 'APP_INVALID');
  if (get('CFBundleIdentifier') !== bundleId) fail('PRIVATE_OR_UNKNOWN_APP');
  if (get('CFBundleExecutable') !== 'Nubidal') fail('APP_INVALID');
  const payload = path.join(app, 'Contents/Resources/app'); directory(payload);
  for (const name of ['launch.cjs', 'package.json', 'dist/src/main/index.js']) plain(path.join(payload, name), 'file');
  if (fs.readFileSync(path.join(payload, 'launch.cjs'), 'utf8') !== launcher()) fail('LAUNCHER_UNSUPPORTED');
  const pkg = JSON.parse(fs.readFileSync(path.join(payload, 'package.json'), 'utf8'));
  if (pkg.name !== 'my-nubidal' || pkg.main !== 'launch.cjs' || get('CFBundleShortVersionString') !== pkg.version || get('CFBundleVersion') !== pkg.version) fail('APP_INVALID');
  version(pkg.version);
  command('/usr/bin/codesign', ['--verify', '--deep', '--strict', app], 'SIGNATURE_INVALID');
  const executable = path.join(app, 'Contents/MacOS/Nubidal'); plain(executable, 'file');
  return { app, version: pkg.version, executable };
}
function findInstalled(home, selected) {
  if (selected) { if (!path.isAbsolute(selected) || path.basename(selected).normalize('NFC') !== '누비달.app') fail('APP_PATH_INVALID'); return selected; }
  const found = [path.join(home, 'Applications/누비달.app'), '/Applications/누비달.app'].filter(exists);
  if (!found.length) fail('APP_NOT_FOUND');
  if (found.length !== 1) fail('MULTIPLE_APPS');
  return found[0];
}
function inventory(root, { app = false } = {}) {
  directory(root);
  const entries = {};
  function walk(dir) {
    for (const name of fs.readdirSync(dir).sort()) {
      const file = path.join(dir, name), relative = path.relative(root, file), s = fs.lstatSync(file);
      // Chromium's closed-session links are not pet data and may point outside
      // the profile. Never follow/copy/delete them; an active lock still refuses.
      if (!app && ['SingletonCookie', 'SingletonSocket'].includes(relative)) continue;
      if (s.isDirectory()) { entries[relative] = { type: 'directory' }; walk(file); }
      else if (s.isFile()) entries[relative] = { type: 'file', size: s.size, sha256: hash(file), executable: Boolean(s.mode & 0o111) };
      else if (app && s.isSymbolicLink()) {
        const target = fs.readlinkSync(file);
        if (path.isAbsolute(target) || !within(root, path.resolve(dir, target)) || !within(root, fs.realpathSync(file))) fail('UNSAFE_PATH');
        entries[relative] = { type: 'link', target };
      } else fail('UNSAFE_PATH');
    }
  }
  walk(root);
  return entries;
}
function validateData(data) {
  directory(data);
  for (const [file, id, newest, oldest, , presence] of STORE_FORMATS) {
    const full = path.join(data, file);
    if (!exists(full)) { if (presence !== 'optional') fail('PET_DATA_MISSING'); continue; }
    for (const suffix of ['-wal', '-shm', '-journal']) if (exists(full + suffix)) fail('STORE_BUSY');
    plain(full, 'file');
    const db = new DatabaseSync(full, { readOnly: true, allowExtension: false });
    try {
      db.exec('PRAGMA trusted_schema=OFF');
      const format = db.prepare('PRAGMA user_version').get().user_version;
      if (db.prepare('PRAGMA application_id').get().application_id !== id || format < oldest || format > newest) fail('STORE_FORMAT_UNSUPPORTED');
      const check = db.prepare('PRAGMA integrity_check').all();
      if (check.length !== 1 || check[0].integrity_check !== 'ok' || db.prepare('PRAGMA foreign_key_check').all().length) fail('STORE_INVALID');
      if (file === CALENDAR_STORE_FILE && !hasCalendarStoreSchema(db)) fail('STORE_INVALID');
      if (file === 'pet/pet.sqlite3') {
        const pet = db.prepare('SELECT pet_id, created_at, stage FROM pet').all();
        if (pet.length !== 1 || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(pet[0].pet_id) || !Number.isFinite(Date.parse(pet[0].created_at)) || !['egg', 'baby'].includes(pet[0].stage)) fail('STORE_INVALID');
      }
    } finally { db.close(); }
  }
}
function ensureClosed(info, data) {
  if (exists(path.join(data, 'SingletonLock'))) fail('APP_RUNNING');
  const files = [info.executable, ...STORE_FORMATS.map(([file]) => path.join(data, file)).filter(exists)];
  const r = spawnSync('/usr/sbin/lsof', ['-nP', '-F', 'p', '--', ...files], { encoding: 'utf8', timeout: 30000 });
  if (r.error || r.signal || ![0, 1].includes(r.status) || r.stderr.trim()) fail('CLOSED_CHECK_FAILED');
  if (r.status === 0 || r.stdout.trim()) fail('APP_RUNNING');
}
function planUpdate({ source, home = os.homedir(), app }) {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') fail('M_CHIP_MAC_REQUIRED');
  const current = inspectApp(findInstalled(home, app)), next = inspectApp(source);
  if (within(source, current.app) || within(current.app, source)) fail('PATH_OVERLAP');
  const comparison = compareVersions(next.version, current.version);
  if (comparison < 0) fail('DOWNGRADE_REFUSED');
  if (comparison === 0) return { current, next, upToDate: true };
  const data = path.join(home, 'Library/Application Support/Nubidal/data');
  directory(data);
  if (within(data, source) || within(source, data) || within(data, current.app) || within(current.app, data)) fail('PATH_OVERLAP');
  ensureClosed(current, data);
  const dataEntries = inventory(data);
  validateData(data);
  if (!equal(dataEntries, inventory(data))) fail('SOURCE_CHANGED');
  fs.accessSync(path.dirname(current.app), fs.constants.W_OK);
  return { current, next, data, dataEntries, upToDate: false };
}
function copyData(source, target, entries) {
  fs.mkdirSync(target, { mode: 0o700 });
  for (const [relative, entry] of Object.entries(entries)) {
    const to = path.join(target, relative);
    if (entry.type === 'directory') fs.mkdirSync(to, { mode: 0o700 });
    else { fs.copyFileSync(path.join(source, relative), to, fs.constants.COPYFILE_EXCL); fs.chmodSync(to, entry.executable ? 0o700 : 0o600); }
  }
  if (!equal(entries, inventory(target))) fail('BACKUP_MISMATCH');
  validateData(target);
}
function writeJSON(file, value) {
  const fd = fs.openSync(file, 'wx', 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(value, null, 2) + '\n'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function applyUpdate(options, progress = () => {}) {
  const plan = planUpdate(options);
  if (plan.upToDate) return { updated: false, version: plan.current.version };
  const { current, next, data, dataEntries } = plan;
  // Serialize update tools. A crash leaves the lock and complete/incomplete
  // backup visible; never guess that a previous transaction is safe to remove.
  const parent = path.dirname(current.app), lock = path.join(parent, '.nubidal-update-lock');
  if (exists(lock)) fail('UPDATE_LOCKED');
  try { fs.mkdirSync(lock, { mode: 0o700 }); } catch (error) { if (error.code === 'EEXIST') fail('UPDATE_LOCKED'); throw error; }
  let backup, oldMoved = false, newMoved = false, safeToUnlock = true;
  try {
    ensureClosed(current, data);
    const backupRoot = path.join(parent, '누비달 업데이트 백업');
    if (!exists(backupRoot)) fs.mkdirSync(backupRoot, { mode: 0o700 });
    directory(backupRoot);
    backup = fs.mkdtempSync(path.join(backupRoot, `${new Date().toISOString().replace(/[:.]/g, '-')}-`));
    fs.chmodSync(backup, 0o700);
    fs.writeFileSync(path.join(backup, 'INCOMPLETE'), '업데이트가 완료되지 않았습니다. recovery.txt를 확인하세요.\n', { flag: 'wx', mode: 0o600 });
    fs.writeFileSync(path.join(backup, 'recovery.txt'), '앱을 정상 종료한 상태에서만 복구하세요. 이 폴더의 이전 누비달.app과 data는 한 쌍입니다.\n실행 전 실패로 앱만 되돌릴 때는 이전 누비달.app을 원래 설치 위치로 복사하세요.\n새 앱을 실행한 뒤 복구할 때는 현재 자료도 별도 보관하고 앱과 data를 함께 복구해야 합니다.\nINCOMPLETE가 있고 이전 앱이나 manifest.json이 없다면 사본이 완성되지 않은 상태이므로 사용하지 마세요.\n', { flag: 'wx', mode: 0o600 });
    progress('펫 자료와 설정을 백업하고 있습니다…');
    copyData(data, path.join(backup, 'data'), dataEntries);
    const oldEntries = inventory(current.app, { app: true });
    progress('새 앱을 확인하고 있습니다…');
    const staged = path.join(backup, '새 누비달.app');
    command('/usr/bin/ditto', [next.app, staged], 'APP_COPY_FAILED');
    const stagedInfo = inspectApp(staged);
    if (stagedInfo.version !== next.version || !equal(inventory(next.app, { app: true }), inventory(staged, { app: true }))) fail('APP_COPY_FAILED');
    ensureClosed(current, data);
    if (!equal(dataEntries, inventory(data)) || !equal(oldEntries, inventory(current.app, { app: true }))) fail('SOURCE_CHANGED');
    writeJSON(path.join(backup, 'manifest.json'), {
      format: 'nubidal-update-backup', version: 1, createdAt: new Date().toISOString(),
      fromVersion: current.version, toVersion: next.version, app: current.app, data,
      profileEntries: dataEntries, appEntries: oldEntries,
      excluded: ['SingletonCookie', 'SingletonSocket'],
    });
    progress('백업을 확인했습니다. 앱을 교체하고 있습니다…');
    const old = path.join(backup, '누비달.app');
    fs.renameSync(current.app, old); oldMoved = true; safeToUnlock = false;
    ensureClosed({ ...current, executable: path.join(old, 'Contents/MacOS/Nubidal') }, data);
    fs.renameSync(staged, current.app); newMoved = true;
    inspectApp(current.app);
    ensureClosed({ ...current, executable: path.join(old, 'Contents/MacOS/Nubidal') }, data);
    ensureClosed(current, data);
    if (!equal(oldEntries, inventory(old, { app: true })) || !equal(dataEntries, inventory(data))) fail('SOURCE_CHANGED');
    fs.unlinkSync(path.join(backup, 'INCOMPLETE'));
    safeToUnlock = true;
    return { updated: true, version: next.version, backup };
  } catch (error) {
    if (oldMoved) {
      try {
        if (newMoved) fs.renameSync(current.app, path.join(backup, '교체 실패한 누비달.app'));
        if (exists(current.app)) fail('ROLLBACK_FAILED');
        fs.renameSync(path.join(backup, '누비달.app'), current.app);
        inspectApp(current.app);
        safeToUnlock = true;
      } catch { const failure = new Error('ROLLBACK_FAILED'); failure.backup = backup; throw failure; }
    }
    const failure = new Error(oldMoved ? 'UPDATE_ROLLED_BACK' : (/^[A-Z_]+$/.test(error.message) ? error.message : 'UPDATE_FAILED'));
    failure.backup = backup;
    throw failure;
  } finally {
    // An interrupted or unrecovered swap must keep the transaction lock.
    if (safeToUnlock) fs.rmdirSync(lock);
  }
}

module.exports = { applyUpdate, planUpdate, inspectApp, findInstalled, inventory, validateData, compareVersions };
