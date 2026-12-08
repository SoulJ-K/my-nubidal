// Uses only freshly-created recipient folders and test copies of signed public
// ZIPs. Production launchers, real installations and user profiles stay intact.
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { inventory, inspectApp } = require('./lib/mac-update.cjs');
const args = process.argv.slice(2);
if (args.length !== 4 || args[0] !== '--artifact' || args[2] !== '--previous' || !path.isAbsolute(args[1]) || !path.isAbsolute(args[3])) throw new Error('USAGE: test-mac-update-artifact.mjs --artifact /release-directory --previous /previous-release.zip');
const root = fileURLToPath(new URL('../', import.meta.url));
const evidence = fs.mkdtempSync(path.join(root, 'out/update-artifact-'));
const fixture = path.join(evidence, 'synthetic recipient'); fs.mkdirSync(fixture);
const home = path.join(fixture, "recipient's home"), appData = path.join(home, 'Library/Application Support'); fs.mkdirSync(appData, { recursive: true });
const data = path.join(appData, 'Nubidal/data'), installed = path.join(home, 'Applications/누비달.app');
const run = (binary, argv, options = {}) => execFileSync(binary, argv, { encoding: 'utf8', timeout: 120000, stdio: 'pipe', ...options });
const sha256 = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function unpack(zip, destination, manifest) {
  assert.equal(sha256(zip), manifest.sha256);
  run('/usr/bin/ditto', ['-x', '-k', zip, destination]);
  return path.join(destination, `nubidal-${manifest.version}-macos-arm64`);
}
const current = JSON.parse(fs.readFileSync(path.join(args[1], 'release.json')));
const previous = JSON.parse(fs.readFileSync(path.join(path.dirname(args[3]), 'release.json')));
const old = unpack(args[3], path.join(fixture, 'old ZIP'), previous);
const next = unpack(path.join(args[1], current.asset), path.join(fixture, 'new ZIP'), current);
fs.mkdirSync(path.dirname(installed), { recursive: true }); run('/usr/bin/ditto', [path.join(old, '누비달.app'), installed]);
assert.equal(inspectApp(installed).version, previous.version);

function runtimeCheck(phase) {
  const runtime = path.join(fixture, phase + '.app'); run('/usr/bin/ditto', [installed, runtime]);
  const payload = path.join(runtime, 'Contents/Resources/app'), launcher = path.join(payload, 'launch.cjs');
  const original = fs.readFileSync(launcher, 'utf8');
  const hook = `{
    const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
    const { app } = require('electron');
    if (${phase === 'blocked-runtime'}) require('electron').dialog.showErrorBox = title => {
      assert.equal(title, '누비달 업데이트 중입니다');
      console.log('PASS: blocked-runtime stops before pet storage startup');
    };
    const originalPath = app.getPath.bind(app);
    app.getPath = name => name === 'appData' ? ${JSON.stringify(appData)} : originalPath(name);
    const directory = ${JSON.stringify(data)}, first = ${phase === 'old-runtime'};
    const { LifecycleRepository } = require('./dist/src/storage/lifecycle-repository.js');
    const { BabyLifeRepository } = require('./dist/src/storage/baby-life-repository.js');
    const { TimerRepository } = require('./dist/src/storage/timer-repository.js');
    if (first) {
      fs.mkdirSync(directory, { recursive: true });
      const egg = require('./dist/src/storage/egg-life-repository.js').openEggLife(directory); egg.close();
      const lifecycle = new LifecycleRepository(directory, { namePolicy: { trim: true, maxCodePoints: 20 }, developmentTrigger: true });
      new BabyLifeRepository(directory).close();
      try {
        let state = lifecycle.apply(lifecycle.read().revision, { type: 'prepare' });
        for (const scene of require('./dist/src/pet/lifecycle.js').hatchScenes) state = lifecycle.apply(state.revision, { type: 'witness', scene });
        lifecycle.apply(state.revision, { type: 'name', name: '업데이트시험별' });
      } finally { lifecycle.close(); }
      const timers = new TimerRepository(directory); timers.insert('update-kept-timer', Date.now(), 3600000, '업데이트 보존 시험'); timers.close();
    }
    const core = require('./dist/src/main/app.js'), start = core.startJarvis;
    const deadline = setTimeout(() => app.exit(7), 20000);
    core.startJarvis = options => start({ ...options, show: false, wifiMonitor: undefined,
      notifySchedule: (_item, report) => report('unsupported'),
      onFailure: () => app.exit(8), onReady: async win => {
        try {
          assert.equal(app.getPath('userData'), directory);
          const snapshot = await win.webContents.executeJavaScript('window.petWindow.snapshot()');
          assert.equal(snapshot.stage, 'baby');
          const lifecycle = new LifecycleRepository(directory, { namePolicy: { trim: true, maxCodePoints: 20 } });
          const state = lifecycle.read(); lifecycle.close();
          assert.equal(state.name, '업데이트시험별');
          const timers = new TimerRepository(directory); assert(timers.get('update-kept-timer')); timers.close();
          const identityFile = ${JSON.stringify(path.join(evidence, 'identity.json'))};
          if (first) fs.writeFileSync(identityFile, JSON.stringify({ petId: snapshot.petId, name: state.name }));
          else assert.equal(snapshot.petId, JSON.parse(fs.readFileSync(identityFile)).petId);
          win.showInactive();
          await new Promise(resolve => setTimeout(resolve, 500));
          const image = await win.webContents.capturePage(); win.hide();
          assert(image.getBitmap().some((v, i) => i % 4 === 3 && v > 16));
          fs.writeFileSync(${JSON.stringify(path.join(evidence, phase + '.png'))}, image.toPNG());
          console.log('PASS: ${phase} existing baby, name, identity and timer');
          clearTimeout(deadline); app.quit();
        } catch (error) { console.error(error.message); app.exit(9); }
      },
    });
  }\n`;
  fs.writeFileSync(launcher, hook + original);
  run('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', runtime]);
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const result = run(path.join(runtime, 'Contents/MacOS/Nubidal'), [], { env, timeout: 30000 });
  assert.match(result, /PASS:/); console.log(result.trim());
}
runtimeCheck('old-runtime');
const before = inventory(data), beforeApp = inventory(installed, { app: true });
const env = { ...process.env, HOME: home }; delete env.ELECTRON_RUN_AS_NODE;
// Verify the bundled runtime actually resolves this isolated HOME before the
// CLI is allowed to discover/inspect any data directory.
const bundled = path.join(next, '누비달.app/Contents/MacOS/Nubidal');
assert.equal(run(bundled, ['-p', 'require("node:os").homedir()'], { env: { ...env, ELECTRON_RUN_AS_NODE: '1' } }).trim(), home);
const script = path.join(next, '업데이트.command');
assert(fs.statSync(script).mode & 0o111, 'Finder에서 열 수 있도록 실행 권한을 보존한다');
const call = flags => spawnSync('/bin/bash', [script, ...flags, '--app', installed], { env, encoding: 'utf8', timeout: 120000 });
let result = call(['--check']); assert.equal(result.status, 0, result.stderr); assert.match(result.stdout, /검사 통과/);
assert.deepEqual(inventory(data), before); assert.deepEqual(inventory(installed, { app: true }), beforeApp);
// Give readline a real pseudo-terminal; macOS `script` refuses a pipe/socket
// on its own stdin. Python is a development-test tool, never a release dependency.
const terminalCancel = `import os, pty, select, signal, sys, time
pid, terminal = pty.fork()
if pid == 0:
    os.execv('/bin/bash', ['/bin/bash', sys.argv[1], '--app', sys.argv[2]])
output = b''
sent = False
deadline = time.monotonic() + 25
while time.monotonic() < deadline:
    readable, _, _ = select.select([terminal], [], [], 0.1)
    if readable:
        try:
            chunk = os.read(terminal, 65536)
        except OSError:
            break
        if not chunk:
            break
        output += chunk
        if '업데이트하려면 y'.encode() in output and not sent:
            os.write(terminal, b'\\n')
            sent = True
else:
    os.kill(pid, signal.SIGTERM)
_, status = os.waitpid(pid, 0)
os.close(terminal)
sys.stdout.buffer.write(output)
sys.exit(os.waitstatus_to_exitcode(status))
`;
const cancel = spawnSync('python3', ['-c', terminalCancel, script, installed],
  { env, encoding: 'utf8', timeout: 30000 });
assert.equal(cancel.status, 0, cancel.stderr); assert.match(cancel.stdout, /취소했습니다/);
assert.deepEqual(inventory(data), before); assert.deepEqual(inventory(installed, { app: true }), beforeApp);
result = call(['--apply']); assert.notEqual(result.status, 0, '비대화형 실행은 명시적 확인 없이 교체하지 않는다');
assert.deepEqual(inventory(installed, { app: true }), beforeApp);
result = call(['--apply', '--yes']); assert.equal(result.status, 0, result.stderr); assert.match(result.stdout, /업데이트 완료/);
assert.deepEqual(inventory(data), before); assert.equal(inspectApp(installed).version, current.version);
const backups = path.join(home, 'Applications/누비달 업데이트 백업'), backup = path.join(backups, fs.readdirSync(backups)[0]);
assert.deepEqual(inventory(path.join(backup, 'data')), before);
assert.deepEqual(inventory(path.join(backup, '누비달.app'), { app: true }), beforeApp);
runtimeCheck('new-runtime'); runtimeCheck('new-restart');
const beforeBlocked = inventory(data);
const block = path.join(fixture, '.nubidal-update-lock'); fs.mkdirSync(block);
runtimeCheck('blocked-runtime'); fs.rmdirSync(block);
const storeEntries = entries => Object.fromEntries(Object.entries(entries).filter(([name]) => /^(pet|assistant)\//.test(name)));
assert.deepEqual(storeEntries(inventory(data)), storeEntries(beforeBlocked));
result = call(['--apply', '--yes']); assert.equal(result.status, 0, result.stderr); assert.match(result.stdout, /이미 이 버전/);
assert.equal(fs.readdirSync(backups).length, 1);
fs.writeFileSync(path.join(evidence, 'result.json'), JSON.stringify({ previousVersion: previous.version, nextVersion: current.version,
  previousArchiveSHA256: previous.sha256, nextArchiveSHA256: current.sha256,
  bundledRuntimeWithoutNodeInstall: true, checkOnlyUnchanged: true, interactiveCancelUnchanged: true, explicitConsentRequired: true,
  profileBytePreserved: true, oldAppBackupMatched: true, existingPetNameAndTimerOnLaunchAndRestart: true, duplicateUpdateUnchanged: true, concurrentNewAppLaunchBlockedBeforeStores: true,
}, null, 2) + '\n');
fs.rmSync(fixture, { recursive: true });
console.log('실제 구버전 ZIP → 업데이트 → 같은 펫 재실행 통과. 결과·화면: ' + evidence);
