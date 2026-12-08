import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { packageMac, macBundleId } from './package-mac.mjs';
import { releaseBundleId, releaseLauncher, releaseMinimumMacOS, releaseRepository } from './lib/mac-release.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(2);
if (args.length && !(args.length === 2 && args[0] === '--artifact' && path.isAbsolute(args[1]))) {
  throw new Error('USAGE: test-mac-release.mjs [--artifact /absolute/release/directory]');
}
test('전달용 실행기는 받는 사람의 저장 위치를 정하고 물려받은 경로를 사용하지 않는다', () => {
  for (const appData of ['/fixture/recipient one/Library/Application Support', "/fixture/recipient'two/Library/Application Support"]) {
    const paths = {}; const loaded = [];
    const env = { JARVIS_PET_USERDATA: '/fixture/old-author-store' };
    runInNewContext(releaseLauncher('dist/src/main/index.js'), {
      require: name => name === 'electron' ? { app: {
        getPath: key => { assert.equal(key, 'appData'); return appData; },
        setPath: (key, value) => { paths[key] = value; },
      } } : name === 'node:path' ? path : loaded.push(name), process: { env },
    });
    const expected = path.join(appData, 'Nubidal', 'data');
    assert.deepEqual(paths, { userData: expected, sessionData: expected });
    assert.equal(env.JARVIS_PET_USERDATA, expected);
    assert.deepEqual(loaded, ['./dist/src/main/index.js']);
  }
});
test('개인용·검사용 자료와 전달용 설정을 섞지 않는다', () => {
  assert.throws(() => releaseLauncher('../outside.js'), /UNEXPECTED_RELEASE_ENTRY/);
  assert.throws(() => packageMac({ distribution: true, existingDataDirectory: '/fixture/old', signingIdentity: 'adhoc' }), /DISTRIBUTION_REQUIRES/);
  assert.throws(() => packageMac({ distribution: true, validation: true, signingIdentity: 'adhoc' }), /DISTRIBUTION_REQUIRES/);
  assert.throws(() => packageMac({ distribution: true, signingIdentity: 'personal-certificate' }), /DISTRIBUTION_REQUIRES/);
  assert.notEqual(releaseBundleId, macBundleId({ existingDirectory: '/fixture/old' }));
  assert.equal(macBundleId({ existingDirectory: '/fixture/old', directory: '/build/a' }), macBundleId({ existingDirectory: '/fixture/old', directory: '/build/b' }));
});
test('설치 도구는 문법과 옵션을 검사하고 앱 없는 상태에서는 설치하지 않는다', () => {
  execFileSync('/bin/bash', ['-n', path.join(root, 'scripts/install-mac.command')]);
  execFileSync('/bin/bash', ['-n', path.join(root, 'scripts/update-mac.command')]);
  const destination = path.join(mkdtempSync(path.join(tmpdir(), 'nubidal-no-app-')), 'Applications');
  const result = spawnSync('/bin/bash', [path.join(root, 'scripts/install-mac.command'), '--install', '--destination', destination], { encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.equal(existsSync(destination), false);
  assert.notEqual(spawnSync('/bin/bash', [path.join(root, 'scripts/install-mac.command'), '--unknown']).status, 0);
});
test('AI 설치 안내는 실제 배포 버전과 경로를 사용한다', () => {
  const guide = readFileSync(path.join(root, 'INSTALL.md'), 'utf8');
  const version = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  assert(guide.includes(`releases/download/v${version}/nubidal-${version}-macos-arm64.zip`));
  assert(guide.includes(`https://github.com/${releaseRepository}/releases/download/v${version}/`));
  assert(!guide.includes('github.com/SoulJ-K/jarvis-pet'));
  assert(guide.includes('shasum -a 256 -c SHA256SUMS.txt'));
  assert(guide.includes('첫 설치 전용'));
  assert(readFileSync(path.join(root, 'README.md'), 'utf8').includes('(INSTALL.md)'));
});

if (args.length) test('실제 압축 파일의 무결성·서명·첫 설치·중복 거부를 격리 폴더에서 확인한다', () => {
  const artifact = args[1];
  const manifest = JSON.parse(readFileSync(path.join(artifact, 'release.json'), 'utf8'));
  assert.equal(manifest.bundleIdentifier, releaseBundleId);
  assert.equal(manifest.repository, releaseRepository);
  assert.equal(manifest.minimumMacOS, releaseMinimumMacOS);
  assert.equal(manifest.published, false);
  assert.equal(manifest.notarized, false);
  const archive = path.join(artifact, manifest.asset);
  assert.equal(createHash('sha256').update(readFileSync(archive)).digest('hex'), manifest.sha256);
  execFileSync('/usr/bin/shasum', ['-a', '256', '-c', 'SHA256SUMS.txt'], { cwd: artifact });
  const fixture = mkdtempSync(path.join(tmpdir(), "nubidal-install recipient's "));
  const unpack = path.join(fixture, 'unpacked');
  execFileSync('/usr/bin/ditto', ['-x', '-k', archive, unpack]);
  const folder = readdirSync(unpack).find(name => name.startsWith('nubidal-'));
  assert(folder);
  const extracted = path.join(unpack, folder);
  const script = path.join(extracted, 'install-mac.command');
  const destination = path.join(fixture, 'Applications with spaces');
  const run = mode => spawnSync('/bin/bash', [script, mode, '--destination', destination], { encoding: 'utf8' });
  let result = run('--check');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(destination), false, '설치 전 검사는 설치 폴더를 만들지 않는다');
  result = run('--install');
  assert.equal(result.status, 0, result.stderr);
  const installed = path.join(destination, '누비달.app');
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', installed]);
  const launcher = path.join(installed, 'Contents/Resources/app/launch.cjs');
  assert.equal(readFileSync(launcher, 'utf8'), releaseLauncher('dist/src/main/index.js'));
  const before = readFileSync(launcher);
  result = run('--install');
  assert.notEqual(result.status, 0);
  assert(result.stderr.includes('이미 있습니다'));
  assert.deepEqual(readFileSync(launcher), before);
  const payload = path.join(installed, 'Contents/Resources/app');
  for (const executable of [path.join(payload, 'dist/native/jarvis-dock-snack.node'),
    path.join(installed, 'Contents/Helpers/JarvisInterpretation'), path.join(installed, 'Contents/Helpers/JarvisWifiPathMonitor')]) {
    const metadata = execFileSync('/usr/bin/otool', ['-l', executable], { encoding: 'utf8' });
    const version = /\bminos (\d+)(?:\.(\d+))?/.exec(metadata);
    assert(version && Number(version[1]) <= Number(releaseMinimumMacOS.split('.')[0]), '내부 실행 파일의 요구 버전이 안내보다 높지 않아야 한다');
  }
  const files = readdirSync(payload, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
    .map(entry => path.relative(payload, path.join(entry.parentPath, entry.name)));
  assert(files.every(file => file === 'package.json' || file === 'launch.cjs' || file === 'dist/native/jarvis-dock-snack.node' || file.startsWith('dist/src/') || ['scripts/update-mac.cjs', 'scripts/lib/mac-update.cjs'].includes(file)));
  assert(existsSync(path.join(extracted, '업데이트.command')));
  assert(statSync(path.join(extracted, '업데이트.command')).mode & 0o111);
  assert(readFileSync(path.join(payload, 'scripts/lib/mac-update.cjs')).equals(readFileSync(path.join(root, 'scripts/lib/mac-update.cjs'))));
  assert(files.every(file => !/\.(db|sqlite3?|env|log)$/.test(file)));
  const appPackage = path.join(extracted, '누비달.app/Contents/Resources/app/package.json');
  const originalPackage = readFileSync(appPackage);
  writeFileSync(appPackage, Buffer.concat([originalPackage, Buffer.from('\n')]));
  const rejected = run('--check');
  assert.notEqual(rejected.status, 0, '내용이 달라진 앱의 서명 검사가 실패해야 한다');
  assert(rejected.stderr.includes('검증에 실패'));
  writeFileSync(appPackage, originalPackage);

  const occupied = path.join(fixture, 'occupied');
  mkdirSync(occupied);
  writeFileSync(path.join(occupied, '누비달.app'), 'existing file sentinel');
  const refusal = spawnSync('/bin/bash', [script, '--install', '--destination', occupied], { encoding: 'utf8' });
  assert.notEqual(refusal.status, 0);
  assert.equal(readFileSync(path.join(occupied, '누비달.app'), 'utf8'), 'existing file sentinel');

  // Exercise the archive's real launcher/code in a resigned test copy only.
  // The only redirects are the platform appData accessor and a hidden test hook.
  // No test flag or data-override capability is added to the shipped application.
  const runtime = path.join(fixture, 'Runtime Check.app');
  execFileSync('/usr/bin/ditto', [installed, runtime]);
  const appData = path.join(fixture, 'recipient app data');
  mkdirSync(appData);
  const prefix = `{
    const assert = require('node:assert/strict');
    const fs = require('node:fs');
    const path = require('node:path');
    const { app } = require('electron');
    const getPath = app.getPath.bind(app);
    app.getPath = name => name === 'appData' ? ${JSON.stringify(appData)} : getPath(name);
    const core = require('./dist/src/main/app.js');
    const start = core.startJarvis;
    const deadline = setTimeout(() => app.exit(2), 20000);
    core.startJarvis = options => start({ ...options, show: false, wifiMonitor: undefined,
      notifySchedule: (_item, report) => report('unsupported'),
      onFailure: code => { console.error('RELEASE_RUNTIME_FAILED', code); app.exit(3); },
      onReady: async win => {
        try {
          const directory = path.join(${JSON.stringify(appData)}, 'Nubidal', 'data');
          assert.equal(app.getPath('userData'), directory);
          assert.equal(app.getPath('sessionData'), directory);
          assert.equal(app.isPackaged, true);
          assert.equal(win.isVisible(), false);
          assert.equal(await win.webContents.executeJavaScript('typeof require'), 'undefined');
          const snapshot = await win.webContents.executeJavaScript('window.petWindow.snapshot()');
          assert.equal(snapshot.stage, 'egg');
          const { TimerRepository } = require('./dist/src/storage/timer-repository.js');
          const timers = new TimerRepository(directory);
          const saved = ${JSON.stringify(path.join(fixture, 'runtime-first.json'))};
          const restart = process.argv.includes('--release-check-restart');
          if (restart) {
            assert.equal(snapshot.petId, JSON.parse(fs.readFileSync(saved, 'utf8')).petId);
            assert(timers.get('release-fixture-timer'));
          } else {
            assert.equal(timers.all().length, 0);
            timers.insert('release-fixture-timer', Date.now(), 3600000);
            fs.writeFileSync(saved, JSON.stringify({ petId: snapshot.petId }));
          }
          timers.close();
          assert.equal(require('./dist/native/jarvis-dock-snack.node').selfTest(), true);
          // A hidden macOS window can return a valid but fully transparent PNG.
          // Show only the synthetic non-focusable window and require painted pixels.
          assert.equal(win.isFocusable(), false);
          win.showInactive();
          let image;
          for (let attempt = 0; attempt < 30; attempt++) {
            await new Promise(resolve => setTimeout(resolve, 100));
            image = await win.webContents.capturePage();
            const bitmap = image.getBitmap();
            let painted = 0;
            for (let offset = 3; offset < bitmap.length; offset += 4) if (bitmap[offset] > 16) painted++;
            if (painted > 1000) break;
            image = null;
          }
          assert(image, '합성 알 본체가 실제로 그려진 화면이어야 한다');
          const png = image.toPNG();
          win.hide();
          fs.writeFileSync(path.join(${JSON.stringify(artifact)}, restart ? 'egg-restart.png' : 'egg-first-launch.png'), png);
          console.log(restart ? 'PASS: release runtime restart and saved timer' : 'PASS: release runtime fresh isolated egg');
          clearTimeout(deadline); app.quit();
        } catch (error) { console.error(error); app.exit(4); }
      },
    });
  }
  `;
  writeFileSync(path.join(runtime, 'Contents/Resources/app/launch.cjs'), prefix + releaseLauncher('dist/src/main/index.js'));
  execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', runtime], { stdio: 'pipe' });
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  for (const restart of [false, true]) {
    const launched = spawnSync(path.join(runtime, 'Contents/MacOS/Nubidal'), restart ? ['--release-check-restart'] : [],
      { env, encoding: 'utf8', timeout: 30000 });
    assert.ifError(launched.error);
    assert.equal(launched.status, 0, `${launched.stdout}\n${launched.stderr}`);
    assert.match(launched.stdout, /PASS: release runtime/);
  }
  console.log(`실제 압축 해제·설치 검사 폴더: ${fixture}`);
});
