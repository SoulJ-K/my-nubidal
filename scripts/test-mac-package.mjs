import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, readFileSync, readdirSync, renameSync, rmSync, mkdtempSync, statSync, writeFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { packageMac, macBundleId, registerMacApp, registeredMacApps, installMacApp, installedDataDirectory, runningMacApp, macInstallArchiveSummary, formatArchiveSummary } from './package-mac.mjs';

import { testMode } from './lib/test-mode.mjs';

const { desktop, env: testEnv } = testMode();
const root = fileURLToPath(new URL('../', import.meta.url));
const identityFixture = '/identity-check/profile';
assert.equal(macBundleId({existingDirectory:identityFixture,directory:'/build/one'}),macBundleId({existingDirectory:identityFixture,directory:'/build/two'}));
assert.notEqual(macBundleId({directory:'/build/one'}),macBundleId({directory:'/build/two'}));
assert.notEqual(macBundleId({existingDirectory:identityFixture,directory:'/build/one'}),macBundleId({existingDirectory:'/identity-check/other',directory:'/build/one'}));
assert.notEqual(macBundleId({validation:true,directory:'/build/one'}),macBundleId({directory:'/build/one'}));
if (!desktop) {
  console.log('합성 경로로 앱 식별값 검사 4건 통과. macOS 앱 묶음 검사 1개 묶음 제외 (빌드·실행·등록·설치 흐름).');
  process.exit(0);
}
execFileSync('npm', ['run', 'build'], { cwd: root, env: testEnv, stdio: 'inherit', timeout: 120_000 });
const lsregister = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';
const packaged = packageMac({ validation: true });
try {
  const files = readdirSync(packaged.payload, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile()).map(entry => path.relative(packaged.payload, path.join(entry.parentPath, entry.name))).sort();
  assert(files.includes('dist/src/main/index.js'));
  assert(files.includes('dist/src/renderer/prompt.html'));
  assert(files.every(file => file === 'package.json' || file === 'launch.cjs' || file.startsWith('dist/src/') || file === 'dist/native/jarvis-dock-snack.node'));
  assert(files.every(file => !/\.(sqlite3?|db|env)$/.test(file)));
  for (const file of files.filter(file => file.startsWith('dist/src/'))) {
    assert.deepEqual(readFileSync(path.join(packaged.payload, file)), readFileSync(path.join(root, file)), file);
  }
  const dockHelper=path.join(packaged.payload,'dist/native/jarvis-dock-snack.node');
  assert(files.includes('dist/native/jarvis-dock-snack.node'));
  assert.deepEqual(readFileSync(dockHelper),readFileSync(path.join(root,'dist/native/jarvis-dock-snack.node')));
  assert.equal(createRequire(import.meta.url)(dockHelper).selfTest(), true);
  const wifiHelper = path.join(packaged.bundle, 'Contents/Helpers/JarvisWifiPathMonitor');
  assert(statSync(wifiHelper).mode & 0o111);
  execFileSync('/usr/bin/codesign', ['--verify', '--strict', wifiHelper], { stdio: 'pipe' });
  if (process.arch === 'arm64') {
    const interpreter = path.join(packaged.bundle, 'Contents/Helpers/JarvisInterpretation');
    assert(existsSync(interpreter));
    execFileSync('/usr/bin/codesign', ['--verify', '--strict', interpreter], { stdio: 'pipe' });
  }
  const identity = execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', path.join(packaged.bundle, 'Contents/Info.plist')], { encoding: 'utf8' }).trim();
  assert.match(identity, /^local\.jarvispet\.validation\.[a-f0-9]{24}$/);
  const env = { ...testEnv };
  delete env.ELECTRON_RUN_AS_NODE;
  const result = spawnSync(packaged.executable, [], { env, encoding: 'utf8', timeout: 30000 });
  process.stdout.write(result.stdout ?? '');
  process.stderr.write(result.stderr ?? '');
  assert.ifError(result.error);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /PASS: packaged runtime/);
  console.log(`PASS: ${files.length} allowlisted packaged files match the build; bundle identity and deep strict signature verified (validation bundle: ad-hoc)`);
  console.log('NOT VERIFIED: Finder installation/launch, native notification delivery, Developer ID signing, notarization, other Macs');
} finally {
  // Only the fresh directory returned by this invocation is removed.
  rmSync(packaged.directory, { recursive: true, force: true });
}

// The production existing-data launcher is tested with fresh fixtures only.
const require = createRequire(import.meta.url);
const { loadOrCreateEgg } = require('../dist/src/storage/pet-repository.js');
const { TimerRepository } = require('../dist/src/storage/timer-repository.js');
const directory = mkdtempSync(path.join(tmpdir(), "jarvis-existing-pet-'check-"));
let existing; let replacement;
try {
  assert.throws(() => packageMac({ existingDataDirectory: 'relative/path' }), /ABSOLUTE_PATH/);
  assert.throws(() => packageMac({ existingDataDirectory: directory }), /EXISTING_PET_NOT_FOUND/);
  assert.throws(() => packageMac({ validation: true, existingDataDirectory: directory }), /VALIDATION_CANNOT/);
  const before = loadOrCreateEgg(directory);
  const timers = new TimerRepository(directory);
  timers.insert('preserved-test-reservation', Date.now());
  const reserved = timers.all(); timers.close();
  const petFile = path.join(directory, 'pet/pet.sqlite3');
  const canonicalDirectory = realpathSync(directory);
  const originalBytes = readFileSync(petFile);
  existing = packageMac({ existingDataDirectory: directory });
  assert.deepEqual(readFileSync(petFile), originalBytes, 'packaging must not change the source pet');
  const files = readdirSync(existing.payload, { recursive: true });
  assert(files.every(file => !/\.(sqlite3?|db|env)$/.test(file)), 'no pet database goes into the app');
  const identity = execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', path.join(existing.bundle, 'Contents/Info.plist')], { encoding: 'utf8' }).trim();
  assert.match(identity, /^local\.jarvispet\.companion\.[a-f0-9]{24}$/);
  assert.notEqual(identity, 'local.jarvispet.preview', 'existing pet must not share legacy Preview identity');
  assert.equal(identity, macBundleId({existingDirectory:canonicalDirectory,directory:existing.directory}));
  const legacyRoutes = registeredMacApps('local.jarvispet.preview');
  registerMacApp(existing.bundle);
  assert.equal(registeredMacApps(identity).preferred, realpathSync(existing.bundle));
  replacement = path.join(existing.directory, 'replacement', 'Jarvis Pet.app');
  execFileSync('/usr/bin/ditto', [existing.bundle, replacement]);
  registerMacApp(replacement);
  assert.deepEqual(registeredMacApps(identity), { paths: [realpathSync(replacement)], preferred: realpathSync(replacement) });
  registerMacApp(existing.bundle);
  assert.deepEqual(registeredMacApps(identity), { paths: [realpathSync(existing.bundle)], preferred: realpathSync(existing.bundle) });
  assert.deepEqual(registeredMacApps('local.jarvispet.preview'), legacyRoutes, 'unrelated legacy registrations remain unchanged');
  assert.deepEqual(readFileSync(petFile), originalBytes, 'activation must not change pet data');
  console.log('PASS: distinct preview/pet identities, stable same-pet identity, selected app routing, replacement routing and unrelated registrations preserved');
  const launcher = readFileSync(path.join(existing.payload, 'launch.cjs'), 'utf8');
  // A path may disappear between packaging and launch. The entry must not run.
  for (const invalid of ['missing', 'empty', 'directory', 'symlink']) {
    let loaded = false; let exitCode; let informed = false;
    runInNewContext('(function(require) {' + launcher + '\n})')((name) => {
      if (name === 'electron') return { dialog: { showErrorBox: () => { informed = true; } }, app: {
        whenReady: () => Promise.resolve(),
        exit: value => { exitCode = value; },
        setPath: () => assert.fail('missing data must not select a new storage location'),
      } };
      if (name === 'node:fs') return { lstatSync: () => {
        if (invalid === 'missing') throw new Error('ENOENT');
        return { isFile: () => invalid !== 'directory', isSymbolicLink: () => invalid === 'symlink', size: invalid === 'empty' ? 0 : 1 };
      } };
      if (name === 'node:path') return path;
      loaded = true;
    });
    await Promise.resolve();
    assert.equal(exitCode, 1); assert.equal(loaded, false); assert.equal(informed, true);
  }
  // Only this disposable package gets a hidden entry. Its production launcher,
  // data selection and packaged runtime still execute unchanged.
  writeFileSync(path.join(existing.payload, 'dist/src/main/index.js'), `
const { app } = require('electron');
const assert = require('node:assert/strict');
const { startJarvis } = require('./app');
const timeout = setTimeout(() => app.exit(2), 20000);
startJarvis({show:false, onFailure: () => app.exit(1), onReady: async win => {
  assert.equal(app.isPackaged, true);
  assert.equal(app.getPath('userData'), ${JSON.stringify(canonicalDirectory)});
  assert.equal(app.getPath('sessionData'), ${JSON.stringify(canonicalDirectory)});
  assert.equal(process.env.JARVIS_PET_USERDATA, ${JSON.stringify(canonicalDirectory)}, 'launch.cjs must mark the folder as chosen so index.js never falls back to the development folder');
  assert.equal(win.isVisible(), false);
  console.log('PASS: existing pet packaged startup, isolated hidden window');
  clearTimeout(timeout); app.quit();
}});
`);
  execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', existing.bundle], { stdio: 'pipe' });
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', existing.bundle], { stdio: 'pipe' });
  const env = { ...testEnv }; delete env.ELECTRON_RUN_AS_NODE;
  const result = spawnSync(existing.executable, [], { env, encoding: 'utf8', timeout: 30000 });
  process.stdout.write(result.stdout ?? ''); process.stderr.write(result.stderr ?? '');
  assert.ifError(result.error); assert.equal(result.status, 0);
  assert.match(result.stdout, /PASS: existing pet packaged startup/);
  assert.deepEqual(loadOrCreateEgg(directory), before, 'same pet and birth time survive packaged startup');
  const restored = new TimerRepository(directory);
  assert.deepEqual(restored.all(), reserved, 'pending reservation survives unchanged'); restored.close();
  console.log('PASS: existing-pet path guards, no DB copy/write during packaging, same pet and pending timer after packaged startup');
} finally {
  if (existing) {
    const registered = registeredMacApps(existing.bundleId).paths;
    for (const candidate of [existing.bundle, replacement]) {
      if (candidate && registered.includes(realpathSync(candidate))) execFileSync(lsregister, ['-u', candidate], {stdio:'pipe'});
    }
    rmSync(existing.directory, { recursive: true, force: true });
  }
  rmSync(directory, { recursive: true, force: true });
}

// Fixed install: temporary install folder and fresh fixture pets only. The
// install folder lives under out/ because LaunchServices ignores /var/folders.
const installRoot = mkdtempSync(path.join(root, 'out', 'install-check-'));
const petRoot = mkdtempSync(path.join(tmpdir(), 'jarvis-install-pets-'));
const petA = path.join(petRoot, 'pet-a'); const petB = path.join(petRoot, 'pet-b');
const installDirectory = path.join(installRoot, 'Applications');
let installedBundleId; let decoy; const installedBundleIds = [];
try {
  loadOrCreateEgg(petA); loadOrCreateEgg(petB);
  const petBytes = readFileSync(path.join(petA, 'pet/pet.sqlite3'));
  assert.throws(() => installMacApp(packageMac({ validation: true }), { installDirectory }), /INSTALL_REQUIRES_EXISTING_DATA/);
  assert.throws(() => installMacApp(packageMac({ existingDataDirectory: petA }), { installDirectory: 'relative' }), /ABSOLUTE_PATH/);
  const first = packageMac({ existingDataDirectory: petA });
  installedBundleId = first.bundleId;
  const one = installMacApp(first, { installDirectory });
  const target = path.join(realpathSync(installDirectory), '누비달.app');
  assert.equal(one.installed, target); assert.equal(one.archived, null);
  assert(!existsSync(first.directory), 'build folder is removed after a first install');
  assert.deepEqual(registeredMacApps(first.bundleId), { paths: [target], preferred: target });
  assert.equal(macInstallArchiveSummary(installDirectory).count, 0);
  const folderId = statSync(target).ino; const firstContents = statSync(path.join(target, 'Contents')).ino;

  assert.equal(one.previousRequirement, null, 'a first install has no previous requirement');
  assert.match(one.requirement ?? '', /^(cdhash H"|identifier ")/, 'the installed app reports its designated requirement');
  assert(['adhoc', 'certificate'].includes(one.signing.kind));
  const legacyTarget = path.join(realpathSync(installDirectory), 'Jarvis Pet.app');
  renameSync(target, legacyTarget);
  const second = packageMac({ existingDataDirectory: petA });
  const two = installMacApp(second, { installDirectory });
  assert(!existsSync(legacyTarget));
  assert.equal(two.previousRequirement, one.requirement, 'the previous requirement is read before the old Contents move');
  // Certificate signing keeps the requirement across rebuilds (D-082); ad-hoc changes it every time.
  if (one.signing.kind === 'certificate') assert.equal(two.requirement, one.requirement);
  else assert.notEqual(two.requirement, one.requirement);
  assert.equal(statSync(target).ino, folderId, 'the .app folder itself is kept for shortcuts and login items');
  assert.notEqual(statSync(path.join(target, 'Contents')).ino, firstContents, 'Contents was replaced');
  assert.equal(statSync(path.join(two.archived, 'Contents')).ino, firstContents, 'previous Contents is archived');
  assert(!two.archived.endsWith('.app') && readdirSync(two.archived).every(name => !name.endsWith('.app')), 'archive is not an app');
  assert.equal(path.dirname(two.archived), path.join(realpathSync(installDirectory), 'Jarvis Pet 이전 버전'));
  assert(!existsSync(second.directory));
  assert.deepEqual(registeredMacApps(first.bundleId), { paths: [target], preferred: target }, 'one route for this identity');
  const summary = macInstallArchiveSummary(installDirectory);
  assert.equal(summary.count, 1); assert(summary.bytes > 100 * 1024 ** 2, 'archive size is measured');
  assert.match(formatArchiveSummary(summary), /^ARCHIVES: 보관본 1개, 합계 0\.\dGB \(5개 또는 1\.5GB 이상이면 정리 검토\)$/);
  assert.match(formatArchiveSummary({ count: 5, bytes: 0 }), /정리 검토 시점입니다$/);
  assert.match(formatArchiveSummary({ count: 1, bytes: 1.5 * 1024 ** 3 }), /정리 검토 시점입니다$/);
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', target], { stdio: 'pipe' });

  // A different pet must never replace this install.
  const other = packageMac({ existingDataDirectory: petB });
  assert.throws(() => installMacApp(other, { installDirectory }), /INSTALLED_APP_IDENTITY_MISMATCH/);
  assert(!existsSync(other.directory), 'refused build is removed');
  assert.equal(execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', path.join(target, 'Contents/Info.plist')], { encoding: 'utf8' }).trim(), first.bundleId);

  // A process running from the installed path blocks replacement.
  const contentsBefore = statSync(path.join(target, 'Contents')).ino;
  decoy = spawn('/bin/bash', ['-c', `exec -a "${path.join(target, 'Contents/MacOS/Nubidal')}" /bin/sleep 60`], { stdio: 'ignore' });
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(runningMacApp(first.bundleId, target), true);
  const third = packageMac({ existingDataDirectory: petA });
  assert.throws(() => installMacApp(third, { installDirectory }), /APP_RUNNING/);
  assert.equal(statSync(path.join(target, 'Contents')).ino, contentsBefore, 'running app is not overwritten');
  assert(!existsSync(third.directory));
  assert.equal(readdirSync(path.join(realpathSync(installDirectory), 'Jarvis Pet 이전 버전')).length, 1, 'no archive on refusal');
  decoy.kill(); decoy = undefined;
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(runningMacApp(first.bundleId, target), false);
  assert.deepEqual(readFileSync(path.join(petA, 'pet/pet.sqlite3')), petBytes, 'install never touches pet data');
  console.log('PASS: fixed install keeps one .app folder, archives previous Contents as a non-app, single route, refuses other pets and running apps');

  // Data relocation (D-084): the same pet's data copied elsewhere may replace the install only with --migrate-from checks.
  const petMoved = path.join(petRoot, 'pet-a-moved');
  cpSync(petA, petMoved, { recursive: true });
  assert.equal(installedDataDirectory(target), realpathSync(petA), 'the installed launcher points at the old data');
  assert.throws(() => installMacApp(packageMac({ existingDataDirectory: petMoved }), { installDirectory }), /INSTALLED_APP_IDENTITY_MISMATCH/);
  assert.throws(() => installMacApp(packageMac({ existingDataDirectory: petMoved }), { installDirectory, migrateFrom: 'relative/path' }), /MIGRATE_FROM_REQUIRES_ABSOLUTE_PATH/);
  assert.throws(() => installMacApp(packageMac({ existingDataDirectory: petMoved }), { installDirectory, migrateFrom: petB }), /MIGRATION_SOURCE_MISMATCH/, 'another pet directory is not the source');
  assert.throws(() => installMacApp(packageMac({ existingDataDirectory: petMoved }), { installDirectory, migrateFrom: path.join(petRoot, 'missing') }), /MIGRATION_SOURCE_NOT_FOUND/);
  // --migrate-from with the unchanged data path is an ordinary reinstall (identities match), so it is not exercised here.
  loadOrCreateEgg(petMoved); // a store that diverged from the source is not a plain copy any more
  const movedAfterOpen = readFileSync(path.join(petMoved, 'pet/pet.sqlite3'));
  if (!movedAfterOpen.equals(petBytes)) {
    assert.throws(() => installMacApp(packageMac({ existingDataDirectory: petMoved }), { installDirectory, migrateFrom: petA }), /MIGRATION_PET_MISMATCH/);
  }
  writeFileSync(path.join(petMoved, 'pet/pet.sqlite3'), petBytes);
  const moved = packageMac({ existingDataDirectory: petMoved });
  const four = installMacApp(moved, { installDirectory, migrateFrom: petA });
  installedBundleIds.push(moved.bundleId);
  assert.equal(four.migratedFrom, realpathSync(petA));
  assert.equal(four.installed, target);
  assert.equal(statSync(target).ino, folderId, 'the .app folder is still the same folder');
  assert.equal(execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', path.join(target, 'Contents/Info.plist')], { encoding: 'utf8' }).trim(), moved.bundleId, 'installed identity follows the new data path');
  assert.equal(installedDataDirectory(target), realpathSync(petMoved), 'the launcher now points at the new data');
  assert.notEqual(four.previousRequirement, four.requirement, 'a new identity means a new permission requirement');
  assert.equal(readdirSync(path.join(realpathSync(installDirectory), 'Jarvis Pet 이전 버전')).length, 2, 'the pre-migration Contents is archived');
  assert.deepEqual(readFileSync(path.join(petA, 'pet/pet.sqlite3')), petBytes, 'migration never touches the old data');
  assert.deepEqual(readFileSync(path.join(petMoved, 'pet/pet.sqlite3')), petBytes, 'migration never touches the new data');
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', target], { stdio: 'pipe' });
  console.log('PASS: data relocation replaces the install only when the installed launcher points at --migrate-from and the pet store is a byte-identical copy');
} finally {
  decoy?.kill();
  for (const id of [installedBundleId, ...installedBundleIds].filter(Boolean)) for (const p of registeredMacApps(id).paths) {
    if (p.startsWith(realpathSync(installRoot))) execFileSync(lsregister, ['-u', p], { stdio: 'pipe' });
  }
  rmSync(installRoot, { recursive: true, force: true });
  rmSync(petRoot, { recursive: true, force: true });
}
