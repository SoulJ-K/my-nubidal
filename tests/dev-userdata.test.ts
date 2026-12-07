import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { applyDefaultUserData, DEV_USERDATA_NAME, USERDATA_ENV } from '../src/main/dev-userdata';

// 2026-10-23: a development run must never use the real pet's parent folder (`…/Application Support/Jarvis Pet`).
// Electron's default before startJarvis(): `<appData>/<package.json name>`, and getName() is that package name.
function fakeApp(appData = '/fake/Application Support') {
  const paths: Record<string, string> = { appData, userData: path.join(appData, 'my-jarvis'), sessionData: path.join(appData, 'my-jarvis') };
  return { paths, getName: () => 'my-jarvis', getPath: (name: 'appData' | 'userData') => paths[name], setPath: (name: 'userData' | 'sessionData', value: string) => { paths[name] = value; } };
}

test('without a launcher-chosen folder, userData and sessionData become the development folder, never "Jarvis Pet"', () => {
  const app = fakeApp();
  assert.equal(applyDefaultUserData(app, {}), path.join('/fake/Application Support', DEV_USERDATA_NAME));
  assert.equal(app.paths.userData, '/fake/Application Support/Jarvis Pet Dev');
  assert.equal(app.paths.sessionData, '/fake/Application Support/Jarvis Pet Dev');
  assert.notEqual(path.basename(app.paths.userData), 'Jarvis Pet');
  assert.equal(DEV_USERDATA_NAME.startsWith('Jarvis Pet'), true, 'stays next to, but apart from, the real pet folder');
});

test('a folder chosen by the launcher wins: the environment marker leaves every path untouched', () => {
  const app = fakeApp();
  app.setPath('userData', '/real/Jarvis Pet/data'); app.setPath('sessionData', '/real/Jarvis Pet/data');
  assert.equal(applyDefaultUserData(app, { [USERDATA_ENV]: '/real/Jarvis Pet/data' }), null);
  assert.equal(app.paths.userData, '/real/Jarvis Pet/data'); assert.equal(app.paths.sessionData, '/real/Jarvis Pet/data');
  // An empty marker is no choice.
  assert.notEqual(applyDefaultUserData(fakeApp(), { [USERDATA_ENV]: '' }), null);
});

test('a folder already set with app.setPath wins even without the marker (test runners that require the entry)', () => {
  const app = fakeApp();
  app.setPath('userData', '/tmp/jarvis-backup-case/data'); // sessionData intentionally left as Electron's default
  assert.equal(applyDefaultUserData(app, {}), null);
  assert.equal(app.paths.userData, '/tmp/jarvis-backup-case/data');
  assert.equal(app.paths.sessionData, '/fake/Application Support/my-jarvis', 'nothing else is touched either');
  // The marker alone is also enough when the path happens to equal the default.
  assert.equal(applyDefaultUserData(fakeApp(), { [USERDATA_ENV]: '/fake/Application Support/my-jarvis' }), null);
});

test('every launcher the packaging script writes marks its folder after choosing it, before loading the app', () => {
  const root = path.join(__dirname, '..', '..');
  const packaging = readFileSync(path.join(root, 'scripts/package-mac.mjs'), 'utf8');
  const launchers = packaging.split("app.setPath('userData', directory)").length - 1;
  assert.equal(launchers, 2, 'existing-pet and preview launchers');
  const marks = packaging.split(`process.env.${USERDATA_ENV} = directory`).length - 1;
  assert.equal(marks, launchers);
  for (const block of packaging.split("app.setPath('userData', directory)").slice(1))
    assert.ok(block.indexOf(`process.env.${USERDATA_ENV} = directory`) < block.indexOf('require('), 'marker precedes require of the entry');
  // The backup tool recognizes installed launchers byte-for-byte and writes the restored one: both carry the marker too.
  const backupTool = readFileSync(path.join(root, 'scripts/lib/manual-backup.mjs'), 'utf8');
  const templates = backupTool.split("app.setPath('userData', directory);").slice(1);
  assert.equal(templates.length, 2, 'installedLauncher and restoredLauncher');
  for (const block of templates) assert.ok(block.indexOf(`process.env.${USERDATA_ENV} = directory`) < block.indexOf("require('./dist/src/main/index.js')"));
  const validation = readFileSync(path.join(root, 'scripts/mac-validation-entry.cjs'), 'utf8');
  assert.ok(validation.indexOf(`process.env.${USERDATA_ENV} = directory`) < validation.indexOf("require('./dist/src/main/app.js')"));
  // The development entry applies the default before starting.
  const entry = readFileSync(path.join(root, 'src/main/index.ts'), 'utf8');
  assert.match(entry, /applyDefaultUserData\(app\)[\s\S]+\bstartJarvis\(/);
});
