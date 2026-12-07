import { readStoredRecurrence } from '../../src/shared/schedule.ts';
import { readLinkBundle } from '../../src/shared/bundle-links.ts';
import { validateTask } from '../../src/shared/task.ts';
// Local manual recovery only. No default data path, app launch, registration,
// network access, overwrite, migration, or automatic retention policy.
import * as fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { hostname } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { chooseSigningIdentity, listCodesigningIdentities } from './signing-identity.mjs';
// Node 24 strips these types without a build. These modules contain pure
// validators only; importing them cannot open/migrate a user's database.
import { validateLifecycle } from '../../src/pet/lifecycle.ts';
import { validateBabyLife } from '../../src/pet/baby-life.ts';
import { validateBabySocial } from '../../src/pet/baby-social.ts';
import { readStoredGrowth } from '../../src/pet/growth.ts';
import { validateMemo } from '../../src/shared/memo.ts';
import { CALENDAR_STORE_FILE, hasCalendarStoreSchema, NOTIFICATION_INTRODUCTION_MARKER, STORE_FORMATS, upgradeCopyFormat } from '../../src/storage/store-formats.ts';

// [file, application id, newest format, oldest format the app still converts, copy naming].
// Every format the app opens is accepted: a pet not yet opened by a newer build is exactly
// when a backup is needed (2026-10-21). The test probes the repositories against this list.
export const stores = STORE_FORMATS;
const fail = code => { throw new Error(code); };
const hash = content => createHash('sha256').update(content).digest('hex');
const json = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const inside = (parent, child) => {
  const rel = path.relative(parent, child);
  return rel === '' || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`));
};
function directory(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isDirectory() || stat.isSymbolicLink()) fail('DIRECTORY_REQUIRED');
}
function regular(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink()) fail('REGULAR_FILE_REQUIRED');
  return stat;
}
function notificationMarkerHash(file) {
  if (regular(file).size !== 0) fail('INVALID_NOTIFICATION_MARKER');
  return hash(Buffer.alloc(0));
}
/** True for any entry at `file` (a link too); the checks that follow refuse what is not a regular file. */
function entryExists(file) {
  try { fs.lstatSync(file); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}
function existing(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) fail('ABSOLUTE_PATH_REQUIRED');
  directory(file);
  return fs.realpathSync.native(file);
}
function destination(file, protectedPaths) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) fail('ABSOLUTE_PATH_REQUIRED');
  let resolved;
  try { resolved = fs.realpathSync.native(file); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    resolved = path.join(fs.realpathSync.native(path.dirname(file)), path.basename(file));
  }
  for (const source of protectedPaths) {
    if (inside(source, resolved) || inside(resolved, source)) fail('PATH_OVERLAP');
  }
  try { fs.lstatSync(resolved); }
  catch (error) { if (error.code === 'ENOENT') return resolved; throw error; }
  fail('TARGET_EXISTS');
}
function command(binary, args, code) {
  const result = spawnSync(binary, args, { encoding: 'utf8', timeout: 120_000, maxBuffer: 8 * 1024 * 1024 });
  if (result.error || result.status !== 0) fail(code);
  return result.stdout.trim(); // Never print command stderr or private profile values.
}
function plist(file, key) {
  return command('/usr/bin/plutil', ['-extract', key, 'raw', file], 'APP_METADATA_INVALID');
}
function putPlist(file, key, value) {
  command('/usr/bin/plutil', ['-replace', key, '-string', value, file], 'APP_REBIND_FAILED');
}
function signature(app) {
  command('/usr/bin/codesign', ['--verify', '--deep', '--strict', app], 'APP_SIGNATURE_INVALID');
}

// The supported original launcher is deliberately matched in full. An arbitrary
// launcher may load appearance/settings from outside its .app and is not portable.
// Byte-identical to the launcher scripts/package-mac.mjs writes. The JARVIS_PET_USERDATA line marks the folder as chosen so
// dist/src/main/index.js never falls back to the development folder (src/main/dev-userdata.ts, 2026-10-23).
export function installedLauncher(data) {
  return `const { app, dialog } = require('electron');
const { lstatSync } = require('node:fs');
const path = require('node:path');
const directory = ${JSON.stringify(data)};
// Recheck at launch: a moved or missing store must not silently create a new pet.
try {
  const stat = lstatSync(path.join(directory, 'pet/pet.sqlite3'));
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size === 0) throw new Error();
} catch {
  console.error('EXISTING_PET_NOT_FOUND: 기존 펫 자료를 찾을 수 없어 실행하지 않습니다.');
  app.whenReady().then(() => {
    dialog.showErrorBox('기존 펫 자료를 찾을 수 없습니다', '지정한 저장 폴더를 확인해 주세요. 새 펫을 만들지 않고 실행을 중단했습니다.');
    app.exit(1);
  });
  return;
}
app.setPath('userData', directory);
app.setPath('sessionData', directory);
process.env.JARVIS_PET_USERDATA = directory;
require('./dist/src/main/index.js');
`;
}
// Keep the previous text accepted: backups may contain an already-restored app.
function restoredLauncherText(data, optionalAware, formats = stores) {
  const statCheck = optionalAware ? `let stat;
    try { stat = lstatSync(path.join(directory, file)); }
    catch (error) {
      if (${JSON.stringify(formats.filter(([, , , , , presence]) => presence === 'optional').map(([file]) => file))}.includes(file) && error.code === 'ENOENT') continue;
      throw error;
    }` : 'const stat = lstatSync(path.join(directory, file));';
  return `// Created by the manual recovery tool; never initializes a missing profile.
const { app, dialog } = require('electron');
const { lstatSync, existsSync } = require('node:fs');
const path = require('node:path');
const directory = ${JSON.stringify(data)};
try {
  if (existsSync(path.join(path.dirname(directory), 'INCOMPLETE')) || existsSync(path.join(directory, 'INCOMPLETE'))) throw new Error();
  for (const file of ${JSON.stringify(formats.map(([file]) => file))}) {
    ${statCheck}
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
}

export function restoredLauncher(data) {
  return restoredLauncherText(data, true);
}

/**
 * Every launcher text this tool accepts for `data`: the current installed/restored templates and
 * the ones apps built before 2026-10-23 (PR #68) carry, which lack the JARVIS_PET_USERDATA line.
 * Those apps still set userData explicitly, so they remain backup-able and restorable. A backup
 * tool must accept the launcher of every app it may be asked to back up, not only the newest build
 * (the 2026-10-21 schedule-format lesson, repeated here on 2026-10-25 with the real pet).
 */
export function acceptedLaunchers(data) {
  const current = [installedLauncher(data), restoredLauncher(data), restoredLauncherText(data, false)];
  // Historical templates must keep their historical store lists exactly (D-096).
  const beforeCalendar = stores.filter(([file]) => file !== CALENDAR_STORE_FILE);
  current.push(restoredLauncherText(data, true, beforeCalendar), restoredLauncherText(data, false, beforeCalendar));
  const beforeTasks = beforeCalendar.filter(([file]) => file !== 'assistant/tasks.sqlite3');
  const beforeMemos = beforeTasks.filter(([file]) => file !== 'assistant/memos.sqlite3');
  current.push(restoredLauncherText(data, true, beforeTasks), restoredLauncherText(data, false, beforeTasks), restoredLauncherText(data, false, beforeMemos));
  const legacy = current.map(text => text.replace('process.env.JARVIS_PET_USERDATA = directory;\n', ''));
  return [...current, ...legacy];
}

export function inspectApplication(input) {
  if (process.platform !== 'darwin') fail('MACOS_REQUIRED');
  const app = existing(input);
  if (!app.endsWith('.app')) fail('APP_BUNDLE_REQUIRED');
  const payload = path.join(app, 'Contents/Resources/app');
  directory(payload);
  const packageFile = path.join(payload, 'package.json'), launchFile = path.join(payload, 'launch.cjs');
  regular(packageFile); regular(launchFile);
  const pkg = json(packageFile), launcher = fs.readFileSync(launchFile, 'utf8');
  if (!['my-jarvis', 'my-nubidal'].includes(pkg.name) || pkg.main !== 'launch.cjs') fail('UNSUPPORTED_APP');
  const literal = launcher.match(/^const directory = ("(?:[^"\\]|\\.)*");$/m)?.[1];
  let data;
  try { data = JSON.parse(literal); } catch { fail('UNSUPPORTED_LAUNCHER'); }
  if (!path.isAbsolute(data) || !acceptedLaunchers(data).includes(launcher)) fail('UNSUPPORTED_LAUNCHER');
  for (const file of ['dist/src/main/index.js', 'dist/src/main/app.js', 'dist/src/renderer/index.html', 'dist/src/renderer/styles.css']) regular(path.join(payload, file));
  // External trial entry points and appearance.json profiles require a separate
  // adapter. The bundled renderer and all its assets are archived together.
  const info = path.join(app, 'Contents/Info.plist'); regular(info);
  const executableName = plist(info, 'CFBundleExecutable');
  if (!/^[\w .()-]+$/.test(executableName)) fail('APP_METADATA_INVALID');
  const executable = path.join(app, 'Contents/MacOS', executableName); regular(executable);
  const bundleId = plist(info, 'CFBundleIdentifier');
  if (!/^local\.jarvispet\.companion\.[a-f0-9]{24}$/.test(bundleId)) fail('UNSUPPORTED_APP_ID');
  signature(app);
  return { app, data, executable, executableName, bundleId, version: pkg.version, appearance: 'bundled-renderer-and-assets' };
}

// Collect literal entries (not followed links). Preserve signed framework links
// only when both their spelling and resolved target remain inside the bundle.
export function inventory(root) {
  directory(root);
  const result = {};
  function walk(dir) {
    for (const name of fs.readdirSync(dir).sort()) {
      const file = path.join(dir, name), key = path.relative(root, file).split(path.sep).join('/');
      const stat = fs.lstatSync(file);
      if (stat.isDirectory()) { result[key] = { type: 'directory' }; walk(file); }
      else if (stat.isFile()) result[key] = { type: 'file', size: stat.size, executable: Boolean(stat.mode & 0o111), sha256: hash(fs.readFileSync(file)) };
      else if (stat.isSymbolicLink()) {
        const link = fs.readlinkSync(file);
        if (path.isAbsolute(link) || !inside(root, path.resolve(dir, link)) || !inside(root, fs.realpathSync.native(file))) fail('EXTERNAL_APP_LINK');
        result[key] = { type: 'link', target: link };
      } else fail('UNSUPPORTED_FILE_KIND');
    }
  }
  walk(root); return result;
}

// These Chromium files are not the pet's source of truth. Unknown root entries
// stop backup; no recursive scan of unrelated user directories or caches.
const cacheNames = new Set(['browser-session', 'Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache',
  'DawnWebGPUCache', 'GPUPersistentCache', 'GraphiteDawnCache', 'blob_storage', 'Session Storage', 'Local Storage', 'Network', 'Preferences', 'Local State',
  'Dictionaries', 'Crashpad', 'Shared Dictionary', 'SharedStorage', 'SharedStorage-wal', 'WebStorage',
  'Network Persistent State', 'TransportSecurity', 'Cookies', 'Cookies-journal', 'Trust Tokens', 'Trust Tokens-journal',
  'SingletonCookie', 'SingletonSocket', 'DIPS', 'DIPS-wal', 'DIPS-shm',
  'declarative_performance_observer.db', 'declarative_performance_observer.db-journal', '.DS_Store', 'pet-diagnostics.log', 'pet-diagnostics.1.log']);
// Google Calendar authorization is local to this device. The temporary name
// matches only the UUID v4 generated by the credential writer.
const googleCalendarCredentialNames = new Set(['google-calendar-oauth.json', 'google-calendar-token.enc']);
const googleCalendarCredentialTemp = /^google-calendar-token-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.tmp$/;
export function profileFiles(root, { ignoreStaleLock = false } = {}) {
  directory(root);
  const excluded = [];
  for (const name of fs.readdirSync(root).sort()) {
    if (name === 'pet' || name === 'assistant') continue;
    if (name === 'INCOMPLETE') fail('PROFILE_INCOMPLETE');
    // Only backupApplication({ staleLockOk }) passes ignoreStaleLock, after staleLock() proved the owner is gone.
    if (name === 'SingletonLock') { if (!ignoreStaleLock) fail('PROFILE_LOCK_PRESENT'); excluded.push(name); continue; }
    if (name === 'appearance.json') fail('EXTERNAL_APPEARANCE_UNSUPPORTED');
    // D-072 automatic same-disk snapshots: history of the same stores, not live state.
    if (name === 'snapshots') { excluded.push(name); continue; }
    if (googleCalendarCredentialNames.has(name) || googleCalendarCredentialTemp.test(name)) {
      regular(path.join(root, name));
      excluded.push(name);
      continue;
    }
    if (!cacheNames.has(name)) fail('UNKNOWN_PROFILE_FILE');
    excluded.push(name);
  }
  const files = {};
  for (const folder of ['pet', 'assistant']) {
    directory(path.join(root, folder));
    for (const name of fs.readdirSync(path.join(root, folder)).sort()) {
      const relative = `${folder}/${name}`;
      // Finder view metadata only; never part of the pet's state.
      if (name === '.DS_Store') { excluded.push(relative); continue; }
      const file = path.join(root, relative);
      if (relative === NOTIFICATION_INTRODUCTION_MARKER) {
        files[relative] = notificationMarkerHash(file);
        continue;
      }
      if (!stores.some(([file]) => file === relative) && upgradeCopyFormat(relative) === null) fail('UNKNOWN_STORE_FILE_OR_SIDECAR');
      if (!regular(file).size) fail('EMPTY_STORE');
      files[relative] = hash(fs.readFileSync(file));
    }
  }
  // An optional store (the memo board) exists only once it holds something; older profiles have none.
  for (const [file, , , , , presence] of stores) if (!files[file] && presence !== 'optional') fail('MISSING_STORE');
  return { files, excluded };
}

// Read-only format/integrity checks. No product constructor, first-run creation,
// schema upgrade, or user state is printed. A backup is not a DB repair tool.
// Older formats are checked with the tables that format has; the app converts them on open.
function validateStores(root) {
  const formats = {};
  for (const [file, appId, version, oldest, , presence] of stores) {
    if (presence === 'optional' && !entryExists(path.join(root, file))) continue;
    const db = new DatabaseSync(path.join(root, file), { readOnly: true, allowExtension: false });
    try {
      db.exec('PRAGMA trusted_schema=OFF');
      const format = db.prepare('PRAGMA user_version').get()?.user_version;
      if (db.prepare('PRAGMA application_id').get()?.application_id !== appId ||
          !Number.isSafeInteger(format) || format < oldest || format > version) fail('UNSUPPORTED_STORE_FORMAT');
      formats[file] = format;
      const check = db.prepare('PRAGMA integrity_check').all();
      if (check.length !== 1 || check[0].integrity_check !== 'ok' || db.prepare('PRAGMA foreign_key_check').all().length) fail('CORRUPT_STORE');
      if (file === CALENDAR_STORE_FILE) {
        if (!hasCalendarStoreSchema(db)) fail('UNSUPPORTED_STORE_FORMAT');
      } else if (file.startsWith('pet/')) {
        // v1 pet row, v2 egg life, v3 name + lifecycle, v4 baby life, v5 baby social, v6 growth after hatching, v7 child experience.
        const pet = db.prepare(`SELECT pet_id,created_at,stage${format >= 3 ? ',name' : ''} FROM pet`).all();
        if (pet.length !== 1) fail('INVALID_PET_RECORDS');
        const p = pet[0];
        if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(p.pet_id) || !Number.isFinite(Date.parse(p.created_at)) ||
            !(format >= 3 ? ['egg', 'baby'] : ['egg']).includes(p.stage)) fail('INVALID_PET_RECORDS');
        if (format >= 2) {
          db.prepare('SELECT elapsed_ms,observed_at_ms FROM egg_life').get() ?? fail('INVALID_PET_RECORDS');
          db.prepare('SELECT kind,occurred_at_ms,elapsed_ms FROM egg_care').all();
        }
        if (format >= 3) {
          const life = db.prepare('SELECT snapshot FROM lifecycle').all();
          if (life.length !== 1) fail('INVALID_PET_RECORDS');
          const state = JSON.parse(life[0].snapshot);
          validateLifecycle(state, p.pet_id, { trim: false, maxCodePoints: Number.MAX_SAFE_INTEGER });
          if (!state || state.petId !== p.pet_id || state.stage !== p.stage || state.name !== p.name ||
              !Number.isSafeInteger(state.revision) || typeof state.ready !== 'boolean') fail('INVALID_PET_RECORDS');
        }
        if (format >= 4) {
          db.prepare('SELECT kind,at_ms,duration_ms FROM baby_experience').all();
          if (format >= 5) db.prepare('SELECT kind,at_ms FROM baby_social_experience').all();
          if (format >= 7) db.prepare('SELECT kind,ask,outcome,at_ms FROM child_experience').all();
          const body = db.prepare('SELECT snapshot FROM baby_life').all();
          const social = format >= 5 ? db.prepare('SELECT snapshot FROM baby_social').all() : [];
          const growth = format >= 6 ? db.prepare('SELECT snapshot FROM growth').all() : [];
          const count = p.stage === 'baby' && typeof p.name === 'string' ? 1 : 0;
          if (body.length !== count || (format >= 5 && social.length !== count) || (format >= 6 && growth.length !== count)) fail('INVALID_PET_RECORDS');
          for (const row of growth) readStoredGrowth(JSON.parse(row.snapshot));
          if (count) {
            const b = JSON.parse(body[0].snapshot); validateBabyLife(b);
            if (!b || !Number.isSafeInteger(b.observedAtMs) || !Number.isSafeInteger(b.elapsedMs)) fail('INVALID_PET_RECORDS');
            if (format >= 5) {
              const s = JSON.parse(social[0].snapshot); validateBabySocial(s);
              if (!s || b.elapsedMs !== s.elapsedMs) fail('INVALID_PET_RECORDS');
            }
          }
        }
      } else if (file.includes('timers')) {
        db.prepare(`SELECT id,started_at,due_at,duration_ms,status,reason,system_delivery,app_displayed${format >= 2 ? ',title,menu,auto_excluded,paused_remaining_ms,restart_of' : ''} FROM timers`).all();
      } else if (file.includes('schedules')) {
        db.prepare('SELECT id,kind,content,due_at,local_date_time,time_zone,utc_offset_minutes,created_at,status,reason,system_delivery,app_displayed FROM schedules').all();
        if (format >= 3) {
          try {
            const rules = db.prepare('SELECT id, kind, content, days, hour, minute, label, time_zone, created_at, status, day_of_month, short_month FROM recurrences');
            for (const row of rules.iterate()) readStoredRecurrence(row);
          } catch { fail('INVALID_SCHEDULE_RECORDS'); }
        }
        if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='schedule_link_bundles'").get()) {
          for (const row of db.prepare('SELECT document FROM schedule_link_bundles').all()) {
            try { readLinkBundle(row.document); } catch { fail('INVALID_SCHEDULE_RECORDS'); }
          }
        }
      } else if (file.includes('tasks')) {
        for (const row of db.prepare('SELECT id,document FROM tasks').all()) {
          try { const task=JSON.parse(row.document); validateTask(task); if(task.id!==row.id) throw new Error(); }
          catch { fail('INVALID_TASK_RECORDS'); }
        }
      } else if (file.includes('memos')) {
        // Row shape only; the words themselves are never printed.
        for (const row of db.prepare('SELECT id,text,created_at FROM memos').all()) {
          try { validateMemo({ id: row.id, text: row.text, createdAt: row.created_at }); } catch { fail('INVALID_MEMO_RECORDS'); }
        }
      } else {
        for (const row of db.prepare('SELECT key,document FROM followups').all()) {
          const r = JSON.parse(row.document);
          if (!r || row.key !== `${r.kind}:${r.id}` || !['timer','alarm','reminder'].includes(r.kind) ||
              !['active','done','cancelled','legacy'].includes(r.status) || !Number.isSafeInteger(r.round) ||
              !Array.isArray(r.rounds) || r.rounds.length !== r.round + 1) fail('INVALID_FOLLOWUP_RECORDS');
        }
      }
    } finally { db.close(); }
  }
  return formats;
}
export function validateProfile(root, options = {}) {
  const before = profileFiles(root, options);
  validateStores(root);
  if (!same(before, profileFiles(root, options))) fail('PROFILE_CHANGED');
  return before;
}

// 2026-10-23 (audit M-4): a lock left by a crash blocks backup, and launching the app to clear it may convert the
// stores first. With the explicit option, the lock is ignored — never deleted — only when it is Electron's
// `<hostname>-<pid>` link, the host is this Mac and that process is gone. ensureClosed() still has to pass as well.
// Returns null when there is no lock, true when it is stale; anything else refuses.
function staleLock(data) {
  const lock = path.join(data, 'SingletonLock');
  let stat;
  try { stat = fs.lstatSync(lock); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  if (!stat.isSymbolicLink()) fail('PROFILE_LOCK_PRESENT');
  const match = /^(.+)-(\d{1,10})$/.exec(fs.readlinkSync(lock));
  if (!match || match[1] !== hostname()) fail('PROFILE_LOCK_PRESENT');
  const pid = Number(match[2]);
  if (!Number.isSafeInteger(pid) || pid <= 1) fail('PROFILE_LOCK_PRESENT');
  const result = spawnSync('/bin/ps', ['-p', String(pid), '-o', 'pid='], { encoding: 'utf8', timeout: 30_000 });
  if (result.error || result.signal || ![0, 1].includes(result.status)) fail('CLOSED_CHECK_FAILED');
  if (result.status === 0 && result.stdout.trim()) fail('PROFILE_LOCK_ACTIVE');
  return true;
}

function ensureClosed(data, appInfo) {
  // A missing store cannot be open; lsof would report it as an error instead.
  const files = [appInfo.executable, ...stores.map(([f]) => path.join(data, f)).filter(file => fs.existsSync(file))];
  const result = spawnSync('/usr/sbin/lsof', ['-nP', '-F', 'p', '--', ...files], { encoding: 'utf8', timeout: 30_000 });
  if (result.error || result.signal || ![0, 1].includes(result.status) || result.stderr.trim()) fail('CLOSED_CHECK_FAILED');
  if (result.stdout.trim() || result.status === 0) fail('APP_OR_PROFILE_IN_USE');
}
function newOutput(target) {
  fs.mkdirSync(target, { mode: 0o700 });
  fs.writeFileSync(path.join(target, 'INCOMPLETE'), '미완료 사본입니다. 실행하거나 복원하지 마세요.\n', { flag: 'wx', mode: 0o600 });
}
function writeJSON(file, value) {
  const fd = fs.openSync(file, 'wx', 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(value, null, 2) + '\n'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function copyProfile(source, target, files) {
  fs.mkdirSync(target, { mode: 0o700 });
  for (const folder of ['pet', 'assistant']) fs.mkdirSync(path.join(target, folder), { mode: 0o700 });
  for (const file of Object.keys(files)) {
    const dest = path.join(target, file);
    fs.copyFileSync(path.join(source, file), dest, fs.constants.COPYFILE_EXCL); fs.chmodSync(dest, 0o600);
  }
  if (!same(validateProfile(target).files, files)) fail('COPY_MISMATCH');
}
function copyApp(source, target, expected) {
  // A pre-existing target is never merged, even if empty.
  try { fs.lstatSync(target); fail('TARGET_EXISTS'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  fs.cpSync(source, target, { recursive: true, force: false, errorOnExist: true, verbatimSymlinks: true });
  if (!same(inventory(target), expected)) fail('APP_COPY_MISMATCH');
}

export function backupApplication({ app, to, confirmClosed = false, staleLockOk = false }) {
  if (!confirmClosed) fail('CONFIRM_CLEAN_EXIT_REQUIRED');
  const info = inspectApplication(app), data = existing(info.data);
  if (inside(info.app, data) || inside(data, info.app)) fail('APP_PROFILE_OVERLAP');
  const target = destination(to, [info.app, data]);
  ensureClosed(data, info);
  const ignoreStaleLock = staleLockOk === true && staleLock(data) === true;
  const profile = validateProfile(data, { ignoreStaleLock }), appEntries = inventory(info.app);
  newOutput(target);
  copyProfile(data, path.join(target, 'data'), profile.files);
  copyApp(info.app, path.join(target, 'Jarvis Pet.app'), appEntries);
  if (!same(profile, profileFiles(data, { ignoreStaleLock })) || !same(appEntries, inventory(info.app))) fail('SOURCE_CHANGED');
  ensureClosed(data, info);
  if (ignoreStaleLock && staleLock(data) !== true) fail('SOURCE_CHANGED');
  writeJSON(path.join(target, 'manifest.json'), { format: 'jarvis-pet-manual-backup', version: 1,
    createdAt: new Date().toISOString(), condition: 'user-confirmed-clean-exit', platform: process.platform, arch: process.arch,
    application: { bundleId: info.bundleId, version: info.version, appearance: info.appearance },
    source: { app: info.app, data: info.data }, profileFiles: profile.files, excluded: profile.excluded, appEntries,
    ...(ignoreStaleLock ? { staleLockIgnored: true } : {}) });
  fs.unlinkSync(path.join(target, 'INCOMPLETE'));
  return { backup: target, files: Object.keys(profile.files).length, appearance: info.appearance, ...(ignoreStaleLock ? { staleLockIgnored: true } : {}) };
}

export function verifyBackup(input) {
  const root = existing(input);
  // Opening a backup in Finder may add view metadata; it is not copied on restore.
  const names = fs.readdirSync(root).filter(name => name !== '.DS_Store').sort();
  if (names.includes('INCOMPLETE')) fail('BACKUP_INCOMPLETE');
  if (!same(names, ['Jarvis Pet.app', 'data', 'manifest.json'])) fail('BACKUP_LAYOUT_INVALID');
  regular(path.join(root, 'manifest.json'));
  let manifest;
  try { manifest = json(path.join(root, 'manifest.json')); } catch { fail('MANIFEST_INVALID'); }
  if (!manifest || manifest.format !== 'jarvis-pet-manual-backup' || manifest.version !== 1 ||
      manifest.condition !== 'user-confirmed-clean-exit' || manifest.platform !== 'darwin' ||
      !['arm64','x64'].includes(manifest.arch)) fail('BACKUP_FORMAT_UNSUPPORTED');
  const data = path.join(root, 'data'), app = path.join(root, 'Jarvis Pet.app');
  const files = validateProfile(data);
  if (files.excluded.some(name => path.posix.basename(name) !== '.DS_Store') || !same(files.files, manifest.profileFiles) || !same(inventory(app), manifest.appEntries)) fail('BACKUP_CHECKSUM_MISMATCH');
  const info = inspectApplication(app); // Reads code/metadata only; never follows its original data path.
  if (!manifest.source || !path.isAbsolute(manifest.source.app ?? '') || !path.isAbsolute(manifest.source.data ?? '') ||
      manifest.source.data !== info.data) fail('MANIFEST_INVALID');
  if (!same(manifest.application, { bundleId: info.bundleId, version: info.version, appearance: info.appearance })) fail('MANIFEST_INVALID');
  return { root, data, app, manifest, info };
}

// Only a newly-created candidate is rewritten and ad-hoc signed. The archived or
// installed app remains byte-for-byte intact; no LaunchServices/TCC operation.
function rebindCopy(app, data, originalBundleId) {
  const bundleId = `local.jarvispet.companion.${hash(data).slice(0, 24)}`;
  const launcher = path.join(app, 'Contents/Resources/app/launch.cjs');
  fs.writeFileSync(launcher, restoredLauncher(data));
  putPlist(path.join(app, 'Contents/Info.plist'), 'CFBundleIdentifier', bundleId);
  const frameworks = path.join(app, 'Contents/Frameworks');
  for (const name of fs.readdirSync(frameworks).filter(n => n.endsWith('.app'))) {
    const file = path.join(frameworks, name, 'Contents/Info.plist'); regular(file);
    const previous = plist(file, 'CFBundleIdentifier');
    if (!previous.startsWith(originalBundleId + '.helper')) fail('HELPER_ID_UNSUPPORTED');
    putPlist(file, 'CFBundleIdentifier', bundleId + previous.slice(originalBundleId.length));
  }
  // Prefer the local certificate so a restored pet keeps its Full Disk Access (D-082); ad-hoc otherwise.
  // Both restore paths (backup restore, snapshot restore) share this so their requirements match.
  const signing = chooseSigningIdentity({ identities: listCodesigningIdentities() });
  command('/usr/bin/codesign', ['--force', '--deep', '--sign', signing.sign, app], 'RESTORED_APP_SIGN_FAILED');
  const restored = inspectApplication(app);
  if (restored.data !== data || restored.bundleId !== bundleId) fail('RESTORE_MISMATCH');
  return { bundleId, signing: signing.kind === 'certificate' ? `certificate:${signing.name}` : 'ad-hoc' };
}

export function restoreApplication({ backup, to }) {
  const source = existing(backup);
  // Protect the entire backup before any writes, including invalid backups.
  const target = destination(to, [source]);
  const verified = verifyBackup(source), { manifest } = verified;
  // Even a NEW child of the original profile/app would modify its directory
  // tree. Preserve those recorded locations too, if this is the original Mac.
  const originalPaths = Object.values(manifest.source).flatMap(file => {
    try { return [file, fs.realpathSync.native(file)]; }
    catch (error) { if (error.code === 'ENOENT') return [file]; throw error; }
  });
  destination(to, [source, ...originalPaths]);
  if (manifest.arch !== process.arch || manifest.platform !== process.platform) fail('RESTORE_PLATFORM_MISMATCH');
  newOutput(target);
  const appName = inspectApplication(verified.app).executableName === 'Nubidal' ? '누비달.app' : 'Jarvis Pet.app';
  const data = path.join(target, 'data'), app = path.join(target, appName);
  copyProfile(verified.data, data, manifest.profileFiles);
  copyApp(verified.app, app, manifest.appEntries);
  const { bundleId, signing } = rebindCopy(app, data, manifest.application.bundleId);
  if (!same(validateProfile(data).files, manifest.profileFiles)) fail('RESTORE_MISMATCH');
  if (!same(verifyBackup(source).manifest, manifest)) fail('BACKUP_CHANGED');
  writeJSON(path.join(target, 'restoration.json'), { format: 'jarvis-pet-manual-restore', version: 1,
    restoredAt: new Date().toISOString(), bundleId, app: appName, data: 'data',
    profileFiles: manifest.profileFiles, appEntries: inventory(app),
    launchStatus: 'not-launched', permissions: 'not-restored', registration: 'not-changed', signing });
  fs.unlinkSync(path.join(target, 'INCOMPLETE'));
  return { restored: target, app, data, launched: false, permissionsRestored: false };
}

// D-072 automatic snapshots: <data>/snapshots/<name>/ holds manifest.json and copies of
// the stores. Listing and restoring only read them; the live profile is never written.
const snapshotName = /^\d{8}T\d{9}Z-(daily|quit|pre-upgrade)-[0-9a-f]{6}$/;
const errorCode = error => /^[A-Z][A-Z0-9_]{1,80}$/.test(error?.message) ? error.message : 'SNAPSHOT_INVALID';
function readSnapshot(folder) {
  directory(folder);
  const visible = dir => fs.readdirSync(dir).filter(name => name !== '.DS_Store').sort();
  if (!same(visible(folder), ['assistant', 'manifest.json', 'pet'])) fail('SNAPSHOT_INCOMPLETE');
  regular(path.join(folder, 'manifest.json'));
  let manifest;
  try { manifest = json(path.join(folder, 'manifest.json')); } catch { fail('SNAPSHOT_MANIFEST_INVALID'); }
  const reason = snapshotName.exec(path.basename(folder))?.[1];
  if (!manifest || manifest.format !== 'jarvis-pet-auto-snapshot' || manifest.version !== 1 || manifest.reason !== reason ||
      typeof manifest.createdAt !== 'string' || !Number.isFinite(Date.parse(manifest.createdAt)) ||
      typeof manifest.appVersion !== 'string' || !manifest.stores || typeof manifest.stores !== 'object') fail('SNAPSHOT_MANIFEST_INVALID');
  // A snapshot taken before every store existed cannot restore a whole pet.
  // Same key order as profileFiles(), so a copied profile compares equal.
  const present = ['pet', 'assistant'].flatMap(folderName => { directory(path.join(folder, folderName)); return visible(path.join(folder, folderName)).map(name => `${folderName}/${name}`); });
  const expected = stores.filter(([file, , , , , presence]) => presence !== 'optional' || present.includes(file)).map(([file]) => file).sort();
  const hasMarker = present.includes(NOTIFICATION_INTRODUCTION_MARKER);
  if (!same(Object.keys(manifest.stores).sort(), expected) ||
      !same(present.filter(file => file !== NOTIFICATION_INTRODUCTION_MARKER).sort(), expected)) fail('SNAPSHOT_INCOMPLETE');
  const markers = manifest.markers;
  if (hasMarker !== (markers !== undefined)) fail('SNAPSHOT_INCOMPLETE');
  if (hasMarker && (!markers || typeof markers !== 'object' ||
      !same(Object.keys(markers), [NOTIFICATION_INTRODUCTION_MARKER]))) fail('SNAPSHOT_MANIFEST_INVALID');
  const files = {};
  for (const file of present) {
    const full = path.join(folder, file);
    if (file === NOTIFICATION_INTRODUCTION_MARKER) {
      files[file] = notificationMarkerHash(full);
      if (markers[file] !== files[file]) fail('SNAPSHOT_CHECKSUM_MISMATCH');
      continue;
    }
    regular(full);
    files[file] = hash(fs.readFileSync(full));
    if (manifest.stores[file]?.sha256 !== files[file]) fail('SNAPSHOT_CHECKSUM_MISMATCH');
  }
  const formats = validateStores(folder);
  for (const file of expected) if (manifest.stores[file].format !== formats[file]) fail('SNAPSHOT_MANIFEST_INVALID');
  return { name: path.basename(folder), createdAt: manifest.createdAt, reason, appVersion: manifest.appVersion, formats,
    olderFormat: stores.some(([file, , newest]) => formats[file] < newest), files };
}
function snapshotFolder(data) {
  const folder = path.join(data, 'snapshots');
  try { directory(folder); return folder; }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
// Read-only listing. Names, times, reasons and formats only; never pet names or task contents.
export function listSnapshots(app) {
  const info = inspectApplication(app), folder = snapshotFolder(existing(info.data));
  const names = folder ? fs.readdirSync(folder).filter(name => snapshotName.test(name)).sort().reverse() : [];
  return names.map(name => {
    try {
      const { files, ...snapshot } = readSnapshot(path.join(folder, name));
      return { ...snapshot, restorable: true };
    } catch (error) { return { name, restorable: false, problem: errorCode(error) }; }
  });
}
function ensureUnlocked(data) {
  for (const [name, code] of [['SingletonLock', 'PROFILE_LOCK_PRESENT'], ['INCOMPLETE', 'PROFILE_INCOMPLETE']]) {
    try { fs.lstatSync(path.join(data, name)); } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    fail(code);
  }
}
// A name pasted with surrounding spaces or a trailing slash, or the full path of a
// folder directly inside this app's snapshots/, means that name. Nothing else does.
function pickedSnapshot(data, input) {
  let name = input.trim().replace(/\/+$/, '');
  if (path.isAbsolute(name)) {
    const folder = snapshotFolder(data);
    let parent;
    try { parent = fs.realpathSync.native(path.dirname(name)); } catch { fail('SNAPSHOT_NOT_FOUND'); }
    if (!folder || parent !== fs.realpathSync.native(folder)) fail('SNAPSHOT_NAME_INVALID');
    name = path.basename(name);
  }
  if (!snapshotName.test(name)) fail('SNAPSHOT_NAME_INVALID');
  return name;
}
export const olderFormatNotice = '복원본의 일부 저장 자료가 현재 앱보다 오래된 형식입니다. 복원본 앱을 처음 열 때 앱이 형식을 변환하고, 변환 전 사본을 같은 폴더에 남깁니다.';
/** Make a NEW restored app + data from one complete snapshot. The installed app, its
 * live data and the snapshot itself stay byte-for-byte intact. */
export function restoreSnapshot({ app, snapshot, to, confirmClosed = false }) {
  if (!confirmClosed) fail('CONFIRM_CLEAN_EXIT_REQUIRED');
  if (typeof snapshot !== 'string') fail('SNAPSHOT_NAME_INVALID');
  const info = inspectApplication(app), data = existing(info.data);
  snapshot = pickedSnapshot(data, snapshot);
  if (inside(info.app, data) || inside(data, info.app)) fail('APP_PROFILE_OVERLAP');
  const target = destination(to, [info.app, data]);
  ensureClosed(data, info); ensureUnlocked(data);
  const folder = path.join(snapshotFolder(data) ?? fail('SNAPSHOT_NOT_FOUND'), snapshot);
  if (!fs.existsSync(folder)) fail('SNAPSHOT_NOT_FOUND');
  const checked = readSnapshot(folder), appEntries = inventory(info.app);
  newOutput(target);
  const appName = info.executableName === 'Nubidal' ? '누비달.app' : 'Jarvis Pet.app';
  const restoredData = path.join(target, 'data'), restoredApp = path.join(target, appName);
  copyProfile(folder, restoredData, checked.files);
  copyApp(info.app, restoredApp, appEntries);
  if (!same(readSnapshot(folder), checked) || !same(appEntries, inventory(info.app))) fail('SOURCE_CHANGED');
  ensureClosed(data, info);
  const { bundleId, signing } = rebindCopy(restoredApp, restoredData, info.bundleId);
  if (!same(validateProfile(restoredData).files, checked.files)) fail('RESTORE_MISMATCH');
  const { files, ...source } = checked;
  writeJSON(path.join(target, 'restoration.json'), { format: 'jarvis-pet-snapshot-restore', version: 1,
    restoredAt: new Date().toISOString(), snapshot: source, bundleId, app: appName, data: 'data',
    profileFiles: files, appEntries: inventory(restoredApp),
    launchStatus: 'not-launched', permissions: 'not-restored', registration: 'not-changed', signing });
  fs.unlinkSync(path.join(target, 'INCOMPLETE'));
  return { restored: target, app: restoredApp, data: restoredData, snapshot: source.name, formats: source.formats,
    olderFormat: source.olderFormat, launched: false, permissionsRestored: false };
}
