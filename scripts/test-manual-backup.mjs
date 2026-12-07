import { registerValidationCleanup } from './lib/validation-cleanup.mjs';
// Every invocation builds into a NEW workspace; never overwrites dist/out or
// opens the real user's profile. Uses only already-installed local tools.
import * as fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { testMode } from './lib/test-mode.mjs';
const { desktop, env: testEnv } = testMode();
const root = fileURLToPath(new URL('../', import.meta.url));
fs.mkdirSync(path.join(root, '.local'), { recursive: true });
const run = fs.realpathSync.native(fs.mkdtempSync(path.join(root, '.local/manual-backup-validation-')));
registerValidationCleanup(root, run);
const project = path.join(run, 'project'); fs.mkdirSync(project); fs.mkdirSync(path.join(run, 'tmp'));
for (const folder of ['src', 'tests', 'scripts']) fs.cpSync(path.join(root, folder), path.join(project, folder), { recursive: true, errorOnExist: true, force: false });
for (const file of ['package.json', 'tsconfig.json']) fs.copyFileSync(path.join(root, file), path.join(project, file));
fs.symlinkSync(path.join(root, 'node_modules'), path.join(project, 'node_modules'));
console.log('합성 수동 백업 검사 위치: ' + run);
if (!desktop) console.log('실제 Electron 앱 시작·재시작을 포함하는 복원 검사 3개 제외.');
// A self-contained 1x1 PNG exercises byte-for-byte artwork preservation.
// Do not depend on private/experimental artwork to run the public backup checks.
const syntheticAsset = path.join(run, 'synthetic-appearance.png');
fs.writeFileSync(syntheticAsset, Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=', 'base64'), { flag: 'wx' });
const env = { ...testEnv, TMPDIR: path.join(run, 'tmp') + '/', JARVIS_NATIVE_NOTIFICATION_TEST: '0',
  MANUAL_BACKUP_TEST_ROOT: run, MANUAL_BACKUP_ASSET: syntheticAsset };
for (const [label, cmd, args] of [
  ['build', 'npm', desktop ? ['run', 'build'] : ['run', 'build', '--', '--headless']],
  ['manual-backup', process.execPath, ['--test', '--test-concurrency=1', 'tests/manual-backup.test.mjs']],
]) {
  const out = fs.openSync(path.join(run, label + '.stdout.log'), 'wx'), err = fs.openSync(path.join(run, label + '.stderr.log'), 'wx');
  const startedAt = Date.now();
  const result = spawnSync(cmd, args, { cwd: project, env, stdio: ['ignore', out, err], timeout: 300_000 });
  fs.closeSync(out); fs.closeSync(err);
  fs.writeFileSync(path.join(run, label + '.result.json'), JSON.stringify({ code: result.status, signal: result.signal,
    error: result.error?.code ?? null, seconds: (Date.now() - startedAt) / 1000 }, null, 2), { flag: 'wx' });
  console.log(label + ': ' + (result.status === 0 ? '통과' : '실패 (보존 로그 확인)'));
  if (result.error || result.status !== 0) { process.exitCode = 1; break; }
}
