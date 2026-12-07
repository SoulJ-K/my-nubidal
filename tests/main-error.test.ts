import { desktopTest } from './fixtures/desktop-test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { describeMainError } from '../src/main/process-guard';

const PRIVATE = ['별이', '생일', '콩이', 'jarvis-private-note', homedir()];

function workspace(t: test.TestContext) {
  const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-main-error-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}
function run(directory: string, mode: string) {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(process.execPath, [path.join(__dirname, 'fixtures/main-error-runner.js'), directory, mode],
    { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const timer = setTimeout(() => child.kill('SIGKILL'), 30_000);
  const started = Date.now();
  return new Promise<{ code: number | null; stdout: string; stderr: string; ms: number }>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', code => { clearTimeout(timer); resolve({ code, stdout, stderr, ms: Date.now() - started }); });
  });
}
const diagnostics = (directory: string) => readFileSync(path.join(directory, 'pet-diagnostics.log'), 'utf8');
const quitSnapshots = (directory: string) => existsSync(path.join(directory, 'snapshots'))
  ? readdirSync(path.join(directory, 'snapshots')).filter(name => name.includes('-quit-')) : [];

test('diagnostic summary keeps type, code and app frames but drops private text and home paths', () => {
  const root = path.join(homedir(), 'Applications', 'Jarvis Pet.app', 'Contents', 'Resources', 'app.asar', 'dist');
  const error = Object.assign(new RangeError(`"콩이" schedule '엄마 생일' failed at ${homedir()}/Library/x.db and file:///Users/someone/a b`),
    { code: 'SQLITE_BUSY' });
  error.stack = `RangeError: hidden\n    at tick (${root}/src/main/app.js:120:5)\n    at node:internal/timers:5:1\n` +
    `    at ${root}/src/storage/schedule-repository.js:30:9\n    at a (${root}/src/main/x.js:1:1)\n    at b (${root}/src/main/y.js:2:2)`;
  const line = describeMainError(error, root);
  assert.match(line, /^type=RangeError code=SQLITE_BUSY stage=none uptime=\d+s /);
  assert.match(line, / at=src\/main\/app\.js:120,src\/storage\/schedule-repository\.js:30,src\/main\/x\.js:1 /);
  for (const text of [...PRIVATE, 'someone', 'Library', '\n']) assert.equal(line.includes(text), false, text);
  assert.match(describeMainError('raw 콩이 text', root), /^type=string .* at=- msg="raw \? text"$/);
  assert.ok(describeMainError(new Error('x'.repeat(500)), root).length < 220, 'message head is bounded');
});

test('a main-process exception is logged without private data, takes the quit snapshot and exits non-zero', desktopTest, async t => {
  const directory = workspace(t);
  const result = await run(directory, 'throw');
  assert.equal(result.code, 1, result.stderr);
  assert.match(result.stdout, /TEST_READY/);
  const log = diagnostics(directory);
  const lines = log.split('\n').filter(line => line.includes('main_uncaught_exception'));
  assert.equal(lines.length, 1, log);
  assert.match(lines[0]!, /main_uncaught_exception type=TypeError stage=egg uptime=\d+s at=tests\/fixtures\/main-error-runner\.js:\d+ msg="Cannot open '\*' at <path> for \?"$/);
  for (const text of [...PRIVATE, directory]) assert.equal(log.includes(text), false, text);
  // The ordinary quit path ran: cleanup request, then the D-072 quit snapshot.
  assert.ok(log.indexOf('app_quit_requested') > log.indexOf('main_uncaught_exception'), log);
  assert.match(log, /snapshot_created_quit/);
  assert.equal(quitSnapshots(directory).length, 1);
  assert.doesNotMatch(log, /main_error_exit_forced/);
});

test('a second exception while quitting exits immediately with a failure code', desktopTest, async t => {
  const directory = workspace(t);
  const result = await run(directory, 'throw-again');
  assert.equal(result.code, 1, result.stderr);
  const log = diagnostics(directory);
  assert.equal(log.split('main_uncaught_exception').length - 1, 2, log);
  assert.match(log, /type=Error .*msg="SECOND_FAILURE"/);
  assert.doesNotMatch(log, /main_error_exit_forced/);
});

test('a quit that never finishes is forced out after the grace period', desktopTest, async t => {
  const directory = workspace(t);
  const result = await run(directory, 'stuck');
  assert.equal(result.code, 1, result.stderr);
  assert.ok(result.ms >= 5_000, `forced exit waits for the grace period (${result.ms}ms)`);
  const log = diagnostics(directory);
  assert.match(log, /main_uncaught_exception/);
  assert.match(log, /snapshot_created_quit/);
  assert.match(log, /main_error_exit_forced/);
});

test('unhandled rejections are recorded, repeats only counted, and the pet keeps running', desktopTest, async t => {
  const directory = workspace(t);
  const result = await run(directory, 'reject');
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /TEST_ALIVE/);
  const log = diagnostics(directory);
  const first = log.split('\n').filter(line => / main_unhandled_rejection /.test(line));
  assert.equal(first.length, 2, log);
  assert.match(first[0]!, /type=Error code=NOTICE_FAILED stage=egg .*msg="NOTICE_FAILED"$/);
  assert.match(first[1]!, /msg="Cannot open '\*' at <path> for \?"$/);
  const repeats = log.split('\n').filter(line => line.includes('main_unhandled_rejection_repeated'));
  assert.deepEqual(repeats.map(line => /count=(\d+)/.exec(line)?.[1]), ['2', '4'], log);
  for (const line of repeats) assert.doesNotMatch(line, /msg=|stage=|uptime=/);
  for (const text of [...PRIVATE, directory]) assert.equal(log.includes(text), false, text);
  assert.doesNotMatch(log, /main_uncaught_exception/);
  assert.match(log, /snapshot_created_quit/);
});
