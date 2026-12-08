import { cpSync, existsSync, lstatSync, realpathSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import electron from 'electron';
import { chooseSigningIdentity, listCodesigningIdentities, describeSignature, designatedRequirement, permissionNotice } from './lib/signing-identity.mjs';
import { releaseBundleId, releaseMinimumMacOS, releaseLauncher } from './lib/mac-release.mjs';
import { buildDockSnackHelper } from './build-dock-snack-helper.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

// Existing pets have a stable identity per canonical data directory. Temporary
// previews/validation builds get separate identities, never the user's identity.
export function macBundleId({ validation = false, existingDirectory, directory }) {
  const kind = existingDirectory ? 'companion' : validation ? 'validation' : 'preview';
  const key = existingDirectory ?? directory;
  if (!path.isAbsolute(key ?? '')) throw new Error('IDENTITY_REQUIRES_ABSOLUTE_PATH');
  return `local.jarvispet.${kind}.${createHash('sha256').update(key).digest('hex').slice(0, 24)}`;
}
const lsregister = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';
export function registeredMacApps(bundleId) {
  const script = `ObjC.import('AppKit'); function run(args) {
    const workspace = $.NSWorkspace.sharedWorkspace;
    const urls = workspace.URLsForApplicationsWithBundleIdentifier(args[0]);
    const preferred = workspace.URLForApplicationWithBundleIdentifier(args[0]);
    return JSON.stringify({ paths: urls ? ObjC.deepUnwrap(urls.valueForKey('path')) : [],
      preferred: preferred.isNil() ? null : ObjC.unwrap(preferred.path) });
  }`;
  const result = JSON.parse(execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script, bundleId], { encoding: 'utf8' }));
  return { paths: result.paths.map(p => p.normalize('NFC')), preferred: result.preferred?.normalize('NFC') ?? null };
}
/** Explicit activation only: keep old bundles/data, change only this identity's routing. */
export function registerMacApp(bundle) {
  bundle = realpathSync(bundle).normalize('NFC');
  const bundleId = execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', path.join(bundle, 'Contents/Info.plist')], { encoding: 'utf8' }).trim();
  if (!/^local\.jarvispet\.(companion|preview|validation)\.[a-f0-9]{24}$/.test(bundleId)) throw new Error('SCOPED_APP_ID_REQUIRED');
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle], { stdio: 'pipe' });
  const previous = registeredMacApps(bundleId).paths;
  try {
    for (const old of previous) if (old !== bundle) execFileSync(lsregister, ['-u', old], { stdio: 'pipe' });
    execFileSync(lsregister, ['-f', bundle], { stdio: 'pipe' });
    const current = registeredMacApps(bundleId);
    if (current.preferred !== bundle || current.paths.some(p => p !== bundle)) throw new Error('APP_ROUTE_VERIFICATION_FAILED');
    return { bundleId, bundle, previous };
  } catch (error) {
    execFileSync(lsregister, ['-u', bundle], { stdio: 'pipe' });
    for (const old of previous) if (existsSync(old)) execFileSync(lsregister, ['-f', old], { stdio: 'pipe' });
    throw error;
  }
}

/** True when this identity runs anywhere, or any process runs from the bundle path. */
export function runningMacApp(bundleId, bundle) {
  const script = `ObjC.import('AppKit'); function run(args) {
    return String($.NSRunningApplication.runningApplicationsWithBundleIdentifier(args[0]).count);
  }`;
  if (Number(execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script, bundleId], { encoding: 'utf8' })) > 0) return true;
  const prefixes = [bundle, existsSync(bundle) ? realpathSync(bundle) : bundle].map(p => path.join(p, 'Contents') + '/');
  return execFileSync('/bin/ps', ['-axww', '-o', 'command='], { encoding: 'utf8' })
    .split('\n').some(line => prefixes.some(prefix => line.normalize('NFC').includes(prefix.normalize('NFC'))));
}

export const defaultMacInstallDirectory = () => path.join(homedir(), 'Applications');
const installedName = '누비달.app';
const legacyName = 'Jarvis Pet.app';
const archiveName = 'Jarvis Pet 이전 버전';

/** Retention is manual for now; this summary tells when to consider pruning. */
export const archiveReviewThreshold = { count: 5, bytes: 1.5 * 1024 ** 3 };
export function macInstallArchiveSummary(installDirectory = defaultMacInstallDirectory()) {
  const archiveRoot = path.join(existsSync(installDirectory) ? realpathSync(installDirectory) : installDirectory, archiveName);
  if (!existsSync(archiveRoot)) return { archiveRoot, count: 0, bytes: 0 };
  const count = readdirSync(archiveRoot, { withFileTypes: true }).filter(entry => entry.isDirectory()).length;
  const kilobytes = Number(execFileSync('/usr/bin/du', ['-sk', archiveRoot], { encoding: 'utf8' }).split('\t')[0]);
  return { archiveRoot, count, bytes: kilobytes * 1024 };
}
export function formatArchiveSummary({ count, bytes }) {
  const review = count >= archiveReviewThreshold.count || bytes >= archiveReviewThreshold.bytes;
  return `ARCHIVES: 보관본 ${count}개, 합계 ${(bytes / 1024 ** 3).toFixed(1)}GB (5개 또는 1.5GB 이상이면 정리 검토)${review ? ' — 정리 검토 시점입니다' : ''}`;
}

/**
 * Install an existing-pet build at one fixed path, then activate it there.
 * The .app folder itself stays; only its Contents is swapped, so shortcuts and
 * login items that resolve by path or by file identity keep the same target.
 * The previous Contents is kept outside any .app folder, so macOS never sees a
 * second app with the same identity. Nothing is deleted automatically.
 */
/** The pet data directory an existing-pet build's launcher points to (null for previews). */
export function installedDataDirectory(bundle) {
  let text;
  try { text = readFileSync(path.join(bundle, 'Contents/Resources/app/launch.cjs'), 'utf8'); } catch { return null; }
  const match = /^const directory = (".*");$/m.exec(text);
  if (!match) return null;
  try { const value = JSON.parse(match[1]); return typeof value === 'string' && path.isAbsolute(value) ? value : null; } catch { return null; }
}

/**
 * Checks for replacing an installed pet app whose data moved elsewhere (D-084).
 * The installed app must point at `migrateFrom`, the new data must be a byte-identical copy
 * of that pet store (the pet was quit, then copied), and the directories must differ.
 * Never opens either database.
 */
function verifyMigration(target, installedId, migrateFrom, built) {
  if (typeof migrateFrom !== 'string' || !path.isAbsolute(migrateFrom)) throw new Error('MIGRATE_FROM_REQUIRES_ABSOLUTE_PATH');
  if (!built.existingDirectory) throw new Error('INSTALL_REQUIRES_EXISTING_DATA');
  let oldDirectory;
  try { oldDirectory = realpathSync(migrateFrom); } catch { throw new Error('MIGRATION_SOURCE_NOT_FOUND'); }
  if (oldDirectory === built.existingDirectory) throw new Error('MIGRATION_SOURCE_SAME_AS_TARGET');
  const launcherDirectory = installedDataDirectory(target);
  const launcherReal = launcherDirectory && existsSync(launcherDirectory) ? realpathSync(launcherDirectory) : launcherDirectory;
  if (launcherReal !== oldDirectory || installedId !== macBundleId({ existingDirectory: oldDirectory })) throw new Error('MIGRATION_SOURCE_MISMATCH');
  const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex');
  let same;
  try { same = digest(path.join(oldDirectory, 'pet/pet.sqlite3')) === digest(path.join(built.existingDirectory, 'pet/pet.sqlite3')); }
  catch { throw new Error('MIGRATION_PET_UNREADABLE'); }
  if (!same) throw new Error('MIGRATION_PET_MISMATCH');
  return oldDirectory;
}

export function installMacApp(built, { installDirectory = defaultMacInstallDirectory(), migrateFrom } = {}) {
  const cleanup = () => rmSync(built.directory, { recursive: true, force: true });
  let target; let renamedFrom; let archived; let swapped = false; let migratedFrom = null;
  try {
    if (!/^local\.jarvispet\.companion\.[a-f0-9]{24}$/.test(built.bundleId)) throw new Error('INSTALL_REQUIRES_EXISTING_DATA');
    if (typeof installDirectory !== 'string' || !path.isAbsolute(installDirectory)) throw new Error('INSTALL_DIR_REQUIRES_ABSOLUTE_PATH');
    mkdirSync(installDirectory, { recursive: true });
    target = path.join(realpathSync(installDirectory), installedName);
    const destination = target;
    const legacy = path.join(path.dirname(target), legacyName);
    const legacyStat = lstatSync(legacy, { throwIfNoEntry: false });
    if (legacyStat) {
      if (!legacyStat.isDirectory() || legacyStat.isSymbolicLink()) throw new Error('INSTALL_TARGET_NOT_APP_FOLDER');
      if (lstatSync(destination, { throwIfNoEntry: false })) throw new Error('BOTH_APP_NAMES_PRESENT');
      target = legacy;
    }
    const readId = bundle => execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', path.join(bundle, 'Contents/Info.plist')], { encoding: 'utf8' }).trim();
    if (existsSync(target)) {
      const stat = lstatSync(target);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('INSTALL_TARGET_NOT_APP_FOLDER');
      let installedId;
      try { installedId = readId(target); } catch { throw new Error('INSTALL_TARGET_UNREADABLE'); }
      // One install path belongs to one pet. Never replace another pet's app,
      // unless the same pet's data verifiably moved (D-084).
      if (installedId !== built.bundleId) {
        if (migrateFrom === undefined) throw new Error('INSTALLED_APP_IDENTITY_MISMATCH');
        migratedFrom = verifyMigration(target, installedId, migrateFrom, built);
        if (runningMacApp(installedId, target)) throw new Error('APP_RUNNING');
      }
    }
    if (runningMacApp(built.bundleId, target)) throw new Error('APP_RUNNING');
    // Full Disk Access is bound to this requirement (D-082); read it before the old Contents move away.
    const previousRequirement = existsSync(target) ? designatedRequirement(target) : null;
    if (target === legacy) {
      renameSync(legacy, destination);
      renamedFrom = legacy;
      target = destination;
    }
    if (existsSync(target)) {
      const archiveRoot = path.join(path.dirname(target), archiveName);
      mkdirSync(archiveRoot, { recursive: true });
      const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '');
      archived = mkdtempSync(path.join(archiveRoot, `${stamp}-`));
      renameSync(path.join(target, 'Contents'), path.join(archived, 'Contents'));
      try {
        renameSync(path.join(built.bundle, 'Contents'), path.join(target, 'Contents'));
      } catch (error) {
        renameSync(path.join(archived, 'Contents'), path.join(target, 'Contents'));
        rmSync(archived, { recursive: true, force: true });
        archived = undefined;
        throw error;
      }
      swapped = true;
      writeFileSync(path.join(archived, 'archived.json'), JSON.stringify({
        bundleId: built.bundleId, archivedAt: new Date().toISOString(), restoreTo: target,
        note: 'Previous Contents only; not an app. Do not rename to .app while the installed app keeps this identity.',
      }, null, 2) + '\n');
    } else {
      renameSync(built.bundle, target);
    }
    swapped = true;
    cleanup();
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', target], { stdio: 'pipe' });
    const activation = registerMacApp(target);
    return { ...activation, installed: target, archived: archived ?? null, migratedFrom,
      signing: built.signing, previousRequirement, requirement: designatedRequirement(target) };
  } catch (error) {
    if (swapped) {
      // Put the previous Contents back (or remove a first install) before failing.
      try {
        if (archived) {
          renameSync(path.join(target, 'Contents'), path.join(archived, 'failed-Contents'));
          renameSync(path.join(archived, 'Contents'), path.join(target, 'Contents'));
          execFileSync(lsregister, ['-f', target], { stdio: 'pipe' });
        } else {
          rmSync(target, { recursive: true, force: true });
        }
      } catch { /* report the original error; the archive keeps the old Contents */ }
    } else cleanup();
    if (renamedFrom) {
      renameSync(target, renamedFrom);
      execFileSync(lsregister, ['-f', renamedFrom], { stdio: 'pipe' });
    }
    throw error;
  }
}

// Local use only. This is deliberately not a release-signing pipeline: no
// hardened runtime, notarization or Developer ID. Signing uses the user's local
// certificate when the keychain has it (D-082) and ad-hoc otherwise; validation
// bundles are always ad-hoc so the package check never touches the keychain.
// https://www.electronjs.org/docs/latest/tutorial/application-distribution
export function packageMac({ validation = false, existingDataDirectory, signingIdentity, distribution = false } = {}) {
  if (distribution && (validation || existingDataDirectory !== undefined || signingIdentity !== 'adhoc')) {
    throw new Error('DISTRIBUTION_REQUIRES_NEW_PET_AND_ADHOC_SIGNING');
  }
  if (distribution && process.arch !== 'arm64') throw new Error('DISTRIBUTION_REQUIRES_ARM64');
  if (validation && existingDataDirectory !== undefined) throw new Error('VALIDATION_CANNOT_USE_EXISTING_DATA');
  const signing = validation ? chooseSigningIdentity({ requested: 'adhoc' })
    : chooseSigningIdentity({ requested: signingIdentity, identities: listCodesigningIdentities() });
  let existingDirectory;
  if (existingDataDirectory !== undefined) {
    if (typeof existingDataDirectory !== 'string' || !path.isAbsolute(existingDataDirectory)) {
      throw new Error('EXISTING_DATA_REQUIRES_ABSOLUTE_PATH');
    }
    // Read metadata only. Packaging must never create, copy or open the pet DB.
    const database = path.join(existingDataDirectory, 'pet/pet.sqlite3');
    let stat;
    try { stat = lstatSync(database); } catch { throw new Error('EXISTING_PET_NOT_FOUND'); }
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size === 0) throw new Error('EXISTING_PET_NOT_FOUND');
    existingDirectory = realpathSync(existingDataDirectory);
  }
  if (process.platform !== 'darwin') throw new Error('MACOS_REQUIRED');
  const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  if (!existsSync(path.join(root, pkg.main))) throw new Error('BUILD_REQUIRED');
  const source = path.resolve(electron, '../../..');
  const out = path.join(root, 'out');
  mkdirSync(out, { recursive: true });
  // Every build gets a fresh directory. Never overwrite an existing preview.
  const directory = mkdtempSync(path.join(out, 'mac-preview-'));
  const name = distribution ? '누비달' : validation ? '누비달 Validation' : existingDirectory ? '누비달' : '누비달 Preview';
  const bundleId = distribution ? releaseBundleId : macBundleId({ validation, existingDirectory, directory });
  const bundle = path.join(directory, name + '.app');
  execFileSync('/usr/bin/ditto', [source, bundle]);
  const contents = path.join(bundle, 'Contents');
  const resources = path.join(contents, 'Resources');
  rmSync(path.join(resources, 'default_app.asar'), { force: true });
  const payload = path.join(resources, 'app');
  mkdirSync(payload);
  // Allowlist the application output, never the repository, tests, .env or DBs.
  const sourceRoot = path.join(root, 'src');
  for (const entry of readdirSync(sourceRoot, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || entry.name.endsWith('.d.ts') || !/\.(ts|html|css)$/.test(entry.name)) continue;
    const relative = path.relative(sourceRoot, path.join(entry.parentPath, entry.name)).replace(/\.ts$/, '.js');
    const destination = path.join(payload, 'dist/src', relative);
    mkdirSync(path.dirname(destination), { recursive: true });
    cpSync(path.join(root, 'dist/src', relative), destination);
  }
  const nativeHelper = path.join(root, 'dist/native/jarvis-dock-snack.node');
  if (!existsSync(nativeHelper)) throw new Error('DOCK_HELPER_BUILD_REQUIRED');
  const wifiHelper = path.join(root, 'dist/native/JarvisWifiPathMonitor');
  if (!existsSync(wifiHelper)) throw new Error('WIFI_HELPER_BUILD_REQUIRED');
  mkdirSync(path.join(payload, 'dist/native'), { recursive: true });
  cpSync(nativeHelper, path.join(payload, 'dist/native/jarvis-dock-snack.node'));
  // Keep the host's SDK version from silently raising the recipient's OS requirement.
  // Existing-pet and preview builds keep their previous build behavior.
  if (distribution) buildDockSnackHelper(path.join(payload, 'dist/native'), { minimumMacOS: releaseMinimumMacOS });
  writeFileSync(path.join(payload, 'package.json'), JSON.stringify({
    name: pkg.name, version: pkg.version, private: true, main: 'launch.cjs',
  }, null, 2) + '\n');
  if (distribution) {
    mkdirSync(path.join(payload, 'scripts/lib'), { recursive: true });
    for (const file of ['update-mac.cjs', 'lib/mac-update.cjs']) {
      cpSync(path.join(root, 'scripts', file), path.join(payload, 'scripts', file));
    }
  }
  const launcher = distribution ? releaseLauncher(pkg.main) : validation
    ? readFileSync(path.join(root, 'scripts/mac-validation-entry.cjs'), 'utf8')
    : existingDirectory ? `const { app, dialog } = require('electron');
const { lstatSync } = require('node:fs');
const path = require('node:path');
const directory = ${JSON.stringify(existingDirectory)};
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
require('./${pkg.main}');
`
    : `const { app } = require('electron');\nconst path = require('node:path');\n// Default preview builds keep using their separate Preview data.\nconst directory = path.join(app.getPath('appData'), 'Jarvis Pet Preview');\napp.setPath('userData', directory);\napp.setPath('sessionData', directory);\nprocess.env.JARVIS_PET_USERDATA = directory;\nrequire('./${pkg.main}');\n`;
  writeFileSync(path.join(payload, 'launch.cjs'), launcher);
  const edit = (plist, key, value) => execFileSync('/usr/bin/plutil', ['-replace', key, '-string', value, plist]);
  const plist = path.join(contents, 'Info.plist');
  const executableName = name.replace('누비달', 'Nubidal');
  renameSync(path.join(contents, 'MacOS/Electron'), path.join(contents, 'MacOS', executableName));
  for (const [key, value] of Object.entries({
    CFBundleName: name, CFBundleDisplayName: name, CFBundleIdentifier: bundleId,
    CFBundleExecutable: executableName,
    CFBundleShortVersionString: pkg.version, CFBundleVersion: pkg.version,
  })) edit(plist, key, value);
  if (distribution) edit(plist, 'LSMinimumSystemVersion', releaseMinimumMacOS);
  edit(plist, 'NSCalendarsFullAccessUsageDescription',
    '선택한 iCloud 캘린더를 찾고, 누비달에서 추가를 허용한 일정의 저장 여부를 확인합니다.');
  const frameworks = path.join(contents, 'Frameworks');
  for (const entry of readdirSync(frameworks).filter(name => name.endsWith('.app'))) {
    const helper = path.join(frameworks, entry, 'Contents/Info.plist');
    const suffix = entry.replace(/^Electron Helper/, '').replace(/\.app$/, '').trim().toLowerCase().replace(/[^a-z]/g, '');
    edit(helper, 'CFBundleIdentifier', `${bundleId}.helper${suffix ? '.' + suffix : ''}`);
    edit(helper, 'CFBundleName', `${name} Helper${suffix ? ' ' + suffix : ''}`);
    edit(helper, 'CFBundleDisplayName', `${name} Helper${suffix ? ' ' + suffix : ''}`);
  }
  const helpers = path.join(contents, 'Helpers');
  mkdirSync(helpers, { recursive: true });
  const executables = [wifiHelper];
  if (process.arch === 'arm64') executables.push(path.join(root, 'dist/native/JarvisInterpretation'));
  for (const executable of executables) {
    const destination = path.join(helpers, path.basename(executable));
    cpSync(executable, destination);
    execFileSync('/usr/bin/codesign', ['--force', '--sign', signing.sign, destination], { stdio: 'pipe' });
    execFileSync('/usr/bin/codesign', ['--verify', '--strict', destination], { stdio: 'pipe' });
  }
  // --deep is sufficient for this local build, not Developer ID release signing.
  // It touches only our newly-created copy of Electron.app. With the local
  // certificate the first run may ask once for keychain access; answer 항상 허용.
  execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', signing.sign, bundle], { stdio: 'pipe' });
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle], { stdio: 'pipe' });
  return { directory, bundle, executable: path.join(contents, 'MacOS', executableName), payload, bundleId, signing, existingDirectory: existingDirectory ?? null };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length === 2 && args[0] === '--activate') {
    console.log(JSON.stringify(registerMacApp(args[1])));
    process.exit(0);
  }
  const usage = 'USAGE: package-mac.mjs [--existing-data /absolute/path/to/data [--install [--install-dir /absolute/dir] [--migrate-from /absolute/old/data]]] [--sign <identity name>|adhoc] | --activate /absolute/path/to/app';
  let existingDataDirectory; let install = false; let installDirectory; let signingIdentity; let migrateFrom;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--existing-data' && existingDataDirectory === undefined && i + 1 < args.length) existingDataDirectory = args[++i];
    else if (args[i] === '--install' && !install) install = true;
    else if (args[i] === '--install-dir' && installDirectory === undefined && i + 1 < args.length) installDirectory = args[++i];
    else if (args[i] === '--sign' && signingIdentity === undefined && i + 1 < args.length) signingIdentity = args[++i];
    else if (args[i] === '--migrate-from' && migrateFrom === undefined && i + 1 < args.length) migrateFrom = args[++i];
    else throw new Error(usage);
  }
  if ((install || installDirectory !== undefined) && existingDataDirectory === undefined) throw new Error('INSTALL_REQUIRES_EXISTING_DATA');
  if (installDirectory !== undefined && !install) throw new Error(usage);
  if (migrateFrom !== undefined && (!install || !path.isAbsolute(migrateFrom))) throw new Error(usage);
  if (install) {
    if (installDirectory !== undefined && !path.isAbsolute(installDirectory)) throw new Error('INSTALL_DIR_REQUIRES_ABSOLUTE_PATH');
    installDirectory ??= defaultMacInstallDirectory();
    // An installed pet keeps its Full Disk Access only with certificate signing (D-082).
    // Ad-hoc installs must be asked for explicitly with --sign adhoc.
    if (chooseSigningIdentity({ requested: signingIdentity, identities: listCodesigningIdentities() }).source === 'fallback') {
      throw new Error('SIGNING_IDENTITY_REQUIRED: 키체인에 신뢰된 "Jarvis Pet Local Signing" 인증서가 없습니다. 인증서를 만들거나(기술 설계의 서명 안내) 권한 재설정을 감수하고 --sign adhoc 으로 다시 실행해 주세요.');
    }
    // Stop before building when the pet is running; installMacApp checks again.
    const planned = path.join(existsSync(installDirectory) ? realpathSync(installDirectory) : installDirectory, installedName);
    for (const dataDirectory of [existingDataDirectory, migrateFrom]) {
      if (dataDirectory !== undefined && path.isAbsolute(dataDirectory) && existsSync(dataDirectory)
        && runningMacApp(macBundleId({ existingDirectory: realpathSync(dataDirectory) }), planned)) {
        throw new Error('APP_RUNNING: 같은 펫 앱이 실행 중입니다. 메뉴의 「누비달 종료」로 정상 종료한 뒤 다시 실행해 주세요.');
      }
    }
  }
  const result = packageMac({ existingDataDirectory, signingIdentity });
  if (install) {
    const installed = installMacApp(result, { installDirectory, migrateFrom });
    console.log(`INSTALLED_APP:${installed.installed}`);
    if (installed.migratedFrom) {
      console.log(`MIGRATED_FROM:${installed.migratedFrom} → ${result.existingDirectory}; 앱 식별값이 바뀌어 전체 디스크 접근 권한을 새 행에서 다시 켜야 합니다. 이전 폴더의 자료는 지우지 않았습니다.`);
    }
    console.log(installed.archived ? `PREVIOUS_CONTENTS_ARCHIVED:${installed.archived}` : 'PREVIOUS_CONTENTS_ARCHIVED:none (first install)');
    console.log(`ACTIVATED:${installed.bundleId}; other registrations of this identity were removed (files kept)`);
    console.log(formatArchiveSummary(macInstallArchiveSummary(installDirectory)));
    console.log(describeSignature(result.signing));
    console.log(permissionNotice(installed));
    console.log('DATA:explicit existing pet directory; no pet data copied; app has NOT been launched');
    process.exit(0);
  }
  console.log(`LOCAL_PREVIEW_APP:${result.bundle}`);
  console.log('ACTIVATION: run package-mac.mjs --activate with this app path before launch; packaging alone does not change app registration');
  console.log(describeSignature(result.signing));
  console.log(existingDataDirectory !== undefined
    ? 'DATA:explicit existing pet directory; no pet data copied; app has NOT been launched'
    : 'DATA:separate Jarvis Pet Preview directory; existing pet data is not used');
}
