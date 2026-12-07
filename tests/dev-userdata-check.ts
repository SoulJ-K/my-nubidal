// Electron check (no window, no pet start): the development default and a launcher's explicit choice in a real `app`.
import assert from 'node:assert/strict';
import { app } from 'electron';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { applyDefaultUserData, DEV_USERDATA_NAME, USERDATA_ENV } from '../src/main/dev-userdata';

const appData = app.getPath('appData');
const realParent = path.join(appData, 'Jarvis Pet');
const realExisted = existsSync(realParent);
assert.equal(process.env[USERDATA_ENV], undefined, 'the check runs without a launcher marker');
// 1. Plain `electron .` path: the development folder, and startJarvis()'s setName() must not move it.
const dev = applyDefaultUserData(app);
assert.equal(dev, path.join(appData, DEV_USERDATA_NAME));
app.setName('Jarvis Pet');
assert.equal(app.getPath('userData'), dev); assert.equal(app.getPath('sessionData'), dev);
assert.notEqual(app.getPath('userData'), realParent);
console.log(`PASS: default development data ${path.basename(app.getPath('userData'))}`);
// 2. A folder set with app.setPath but no marker (a test runner requiring the entry) is left alone.
const chosen = path.join(appData, 'Jarvis Pet Check Explicit'); // never created: nothing is written here
app.setPath('userData', chosen); app.setPath('sessionData', chosen);
assert.equal(applyDefaultUserData(app), null);
assert.equal(app.getPath('userData'), chosen); assert.equal(app.getPath('sessionData'), chosen);
console.log('PASS: explicitly set data folder kept without a marker');
// 3. A launcher's choice (launch.cjs sets both paths and the marker) is left alone, through setName too.
process.env[USERDATA_ENV] = chosen;
assert.equal(applyDefaultUserData(app), null);
app.setName('Jarvis Pet');
assert.equal(app.getPath('userData'), chosen); assert.equal(app.getPath('sessionData'), chosen);
assert.equal(existsSync(chosen), false);
assert.equal(existsSync(realParent), realExisted, 'the check neither creates nor touches the real pet parent folder');
console.log('PASS: launcher-chosen data folder kept through setName');
app.exit(0);
