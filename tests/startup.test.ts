import { desktopTest } from './fixtures/desktop-test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { DatabaseSync } from 'node:sqlite';
import { loadOrCreateEgg, petDatabasePath } from '../src/storage/pet-repository';
import { LifecycleRepository } from '../src/storage/lifecycle-repository';
import { BabyLifeRepository } from '../src/storage/baby-life-repository';
import { hatchScenes } from '../src/pet/lifecycle';
import { growthDocument, type Growth } from '../src/pet/growth';

test('temporary smoke cleanup reports busy-directory failures without uncaught dialogs', () => {
  for (const filename of ['baby-social-smoke.js', 'baby-smoke.js', 'egg-smoke.js', 'timer-smoke.js']) {
    let quit: (() => void) | undefined;
    let removalFails = true;
    const warnings: string[] = [];
    const removals: Array<{ target: string; recursive: boolean; force: boolean; maxRetries: number }> = [];
    const reachedRegistration = new Error('QUIT_HANDLER_CAPTURED');
    const isolatedDirectory = path.join(tmpdir(), 'jarvis-cleanup-fake');
    const fakeApp = {
      setName() {}, setPath() {},
      on(event: string, callback: () => void) {
        if (event === 'quit') { quit = callback; throw reachedRegistration; }
      },
    };
    // Evaluate the real compiled entry only as far as its quit registration.
    // No Electron app, window, database or real temporary directory is created.
    assert.throws(() => runInNewContext(readFileSync(path.join(__dirname, filename), 'utf8'), {
      exports: {}, console: { warn: (message: string) => warnings.push(message) },
      require(name: string) {
        if (name === 'electron') return { app: fakeApp };
        if (name === 'node:path') return path;
        if (name === 'node:os') return { tmpdir };
        if (name === 'node:fs') return {
          mkdtempSync: () => isolatedDirectory,
          rmSync(target: string, options: { recursive: boolean; force: boolean; maxRetries: number }) {
            removals.push({ target, recursive: options.recursive, force: options.force, maxRetries: options.maxRetries });
            if (removalFails) throw Object.assign(new Error('Directory not empty'), { code: 'ENOTEMPTY' });
          },
        };
        return {};
      },
    }), error => error === reachedRegistration);
    assert.ok(quit);
    assert.doesNotThrow(quit);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0]!, /cleanup incomplete/);
    removalFails = false;
    assert.doesNotThrow(quit);
    assert.equal(warnings.length, 1, 'successful cleanup adds no warning');
    assert.equal(removals.length, 2);
    for (const removal of removals) assert.deepEqual(removal,
      { target: isolatedDirectory, recursive: true, force: true, maxRetries: 3 });
  }
});

function workspace(t: test.TestContext) {
  const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-startup-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}
function launch(directory: string, mode = 'once') {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(process.execPath, [path.join(__dirname, 'fixtures/app-runner.js'), directory, mode],
    { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  let resolveReady: (value: unknown) => void;
  let rejectReady: (error: Error) => void;
  const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  // Error scenarios intentionally exit without reaching ready.
  void ready.catch(() => {});
  child.stdout.on('data', chunk => {
    stdout += chunk;
    const line = stdout.split('\n').find(line => line.startsWith('TEST_READY:'));
    if (line) resolveReady(JSON.parse(line.slice('TEST_READY:'.length)));
  });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const timer = setTimeout(() => child.kill('SIGKILL'), 25_000);
  const closed = new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', code => {
      clearTimeout(timer);
      rejectReady(new Error(`Exited before ready (${code}): ${stderr}`));
      resolve({ code, stdout, stderr });
    });
  });
  return { child, ready, closed };
}

test('real Electron startup restores the same stored AND rendered egg across launches', desktopTest, async t => {
  const directory = workspace(t);
  const first = launch(directory);
  const firstPet = await first.ready as { snapshot: { petId: string }; rendered: string };
  assert.equal((await first.closed).code, 0);
  assert.equal(firstPet.rendered, firstPet.snapshot.petId);
  const second = launch(directory);
  assert.deepEqual(await second.ready, firstPet);
  assert.equal((await second.closed).code, 0);
});

test('real tray menus show only the current stage guide and never restore completed growth after restart', desktopTest, async t => {
  for (const stage of ['egg', 'baby', 'child', 'adult'] as const) {
    const directory = workspace(t);
    if (stage !== 'egg') {
      const life = new LifecycleRepository(directory, { namePolicy: { trim: true, maxCodePoints: 20 }, developmentTrigger: true });
      let state = life.apply(0, { type: 'prepare' });
      for (const scene of hatchScenes) state = life.apply(state.revision, { type: 'witness', scene });
      life.apply(state.revision, { type: 'name', name: '메뉴 시험' }); life.close();
      new BabyLifeRepository(directory).close();
      if (stage !== 'baby') {
        const now = Date.now(), day = 24 * 60 * 60_000;
        const growth: Growth = { stage, readyAtMs: now - 16 * day, childSinceMs: now - 15 * day,
          scene: 'introduced', revision: 8, adultInvitedAtMs: now - day,
          ...(stage === 'adult' && { adultSinceMs: now - day }) };
        const db = new DatabaseSync(petDatabasePath(directory));
        db.prepare('UPDATE growth SET snapshot=?').run(growthDocument(growth)); db.close();
      }
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      const run = launch(directory, 'stage-menu');
      const { labels } = await run.ready as { labels: string[] };
      assert.equal((await run.closed).code, 0);
      assert.equal(labels.filter(label => /^알 .*안내/.test(label)).length, stage === 'egg' ? 1 : 0, `${stage}: egg guide`);
      assert.equal(labels.filter(label => /^아기 .*안내/.test(label)).length, stage === 'baby' ? 1 : 0, `${stage}: baby guide`);
      assert.equal(labels.filter(label => /^어린이 안내/.test(label)).length, stage === 'child' ? 1 : 0, `${stage}: child guide`);
      assert.equal(labels.includes('성체 성장 함께 보기'), stage === 'child');
      assert.equal(labels.includes('성체 성장 이어보기'), false);
      if (stage === 'adult') {
        assert.equal(labels.some(label => /성장/.test(label)), false);
        assert.ok(labels.includes('먼저 제안하기'), 'adult assistant abilities stay available');
        assert.ok(labels.some(label => label.startsWith('AI 도움')), 'AI settings are independent of the child guide menu');
      }
    }
  }
});

test('second app exits without opening an egg or changing its identity', desktopTest, async t => {
  const directory = workspace(t);
  const first = launch(directory, 'hold');
  try {
    await first.ready;
    const before = readFileSync(petDatabasePath(directory));
    const second = await launch(directory).closed;
    assert.equal(second.code, 0, second.stderr);
    assert.equal(second.stdout.includes('TEST_READY:'), false);
    assert.deepEqual(readFileSync(petDatabasePath(directory)), before);
  } finally { first.child.kill('SIGTERM'); await first.closed; }
});

test('a crashed pet renderer recovers in one window, stops a crash loop, and allows deliberate retry', desktopTest, async t => {
  for (const stage of ['egg', 'baby'] as const) {
    const directory = workspace(t);
    if (stage === 'baby') {
      const lifecycle = new LifecycleRepository(directory, {
        namePolicy: { trim: true, maxCodePoints: 20 }, developmentTrigger: true,
      });
      let state = lifecycle.apply(0, { type: 'prepare' });
      for (const scene of hatchScenes) state = lifecycle.apply(state.revision, { type: 'witness', scene });
      lifecycle.apply(state.revision, { type: 'name', name: '별' });
      lifecycle.close();
      new BabyLifeRepository(directory).close();
    }
    const original = loadOrCreateEgg(directory);
    const result = launch(directory, 'renderer-crash');
    const ready = await result.ready as { snapshot: { petId: string; stage: string }; windows: number };
    assert.equal(ready.snapshot.petId, original.petId);
    assert.equal(ready.snapshot.stage, stage);
    assert.equal((await result.closed).code, 0);
    assert.deepEqual(loadOrCreateEgg(directory), original);
    const db = new DatabaseSync(petDatabasePath(directory), { readOnly: true });
    assert.equal(db.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok');
    if (stage === 'baby') {
      assert.equal(db.prepare('SELECT name FROM pet WHERE singleton=1').get()?.name, '별');
      assert.equal(db.prepare('SELECT count(*) AS n FROM baby_experience').get()?.n, 0);
      assert.equal(db.prepare('SELECT count(*) AS n FROM baby_social_experience').get()?.n, 0);
    }
    db.close();
    const log = readFileSync(path.join(directory, 'pet-diagnostics.log'), 'utf8');
    assert.equal((log.match(/pet_renderer_reload_attempt/g) ?? []).length, 2);
    assert.match(log, /pet_renderer_recovery_exhausted/);
    assert.match(log, /pet_renderer_manual_reload/);
    assert.match(log, /app_quit_requested/);
    assert.equal(log.includes(original.petId), false);
    assert.equal(log.includes('별'), false);
  }
});

test('corrupt storage makes real startup fail before any egg window is created', desktopTest, async t => {
  const directory = workspace(t);
  mkdirSync(path.dirname(petDatabasePath(directory)));
  writeFileSync(petDatabasePath(directory), 'preserve original');
  const result = await launch(directory).closed;
  assert.equal(result.code, 1, result.stderr);
  assert.match(result.stdout, /TEST_FAILURE:.*"windows":0/);
  assert.equal(result.stdout.includes('TEST_READY:'), false);
  assert.equal(readFileSync(petDatabasePath(directory), 'utf8'), 'preserve original');
});

test('write failure is not shown as a successful new egg', desktopTest, async t => {
  const directory = workspace(t);
  writeFileSync(path.join(directory, 'pet'), 'preserve obstacle');
  const result = await launch(directory).closed;
  assert.equal(result.code, 1, result.stderr);
  assert.match(result.stdout, /TEST_FAILURE:.*"windows":0/);
  assert.equal(readFileSync(path.join(directory, 'pet'), 'utf8'), 'preserve obstacle');
});

test('terminating a running app preserves the already committed identity', desktopTest, async t => {
  const directory = workspace(t);
  const first = launch(directory, 'hold');
  try {
    await first.ready;
    const snapshot = loadOrCreateEgg(directory);
    first.child.kill('SIGKILL');
    await first.closed;
    const next = launch(directory);
    const restored = await next.ready as { snapshot: unknown };
    assert.deepEqual(restored.snapshot, snapshot);
    assert.equal((await next.closed).code, 0);
  } finally { if (first.child.exitCode === null) first.child.kill('SIGKILL'); }
});

interface ObservedEgg {
  snapshot: { petId: string; createdAt: string; stage: 'egg' };
  state: { behavior: 'idle' | 'reacting'; revision: number };
  rendered: string;
  behavior: string;
  reacting: boolean;
}
interface ExercisedEgg {
  exercise: { initial: ObservedEgg; clicked: ObservedEgg; reloaded: ObservedEgg; rested: ObservedEgg };
}
function checkExercise(report: ExercisedEgg, expected?: ObservedEgg['snapshot']) {
  const { initial, clicked, reloaded, rested } = report.exercise;
  if (expected) assert.deepEqual(initial.snapshot, expected);
  assert.deepEqual(initial.state, { behavior: 'idle', revision: 0 });
  assert.deepEqual(clicked.state, { behavior: 'reacting', revision: 1 });
  assert.equal(clicked.reacting, true);
  assert.ok(reloaded.state.revision >= 1);
  assert.deepEqual(rested.state, { behavior: 'idle', revision: 2 });
  assert.equal(rested.reacting, false);
  for (const observation of [initial, clicked, reloaded, rested]) {
    assert.deepEqual(observation.snapshot, initial.snapshot);
    assert.equal(observation.rendered, initial.snapshot.petId);
    assert.equal(observation.behavior, observation.state.behavior);
  }
  return initial.snapshot;
}

test('combined app: create → real page click → reaction → reload → rest → quit → restore → click again', desktopTest, async t => {
  const directory = workspace(t);
  const first = launch(directory, 'exercise');
  const identity = checkExercise(await first.ready as ExercisedEgg);
  assert.equal((await first.closed).code, 0);
  assert.deepEqual(loadOrCreateEgg(directory), identity);
  const second = launch(directory, 'exercise');
  checkExercise(await second.ready as ExercisedEgg, identity);
  assert.equal((await second.closed).code, 0);
  // Care is durable; transient presentation state is not stored.
  const db = new DatabaseSync(petDatabasePath(directory), { readOnly: true });
  assert.equal(db.prepare('SELECT count(*) AS n FROM egg_care').get()?.n, 2);
  assert.deepEqual(db.prepare('SELECT DISTINCT kind FROM egg_care').all().map(row => row.kind), ['touch']);
  db.close();
});

test('combined app: killed during reaction restores same egg at rest and accepts another page click', desktopTest, async t => {
  const directory = workspace(t);
  const first = launch(directory, 'react-hold');
  try {
    const report = await first.ready as ExercisedEgg;
    assert.equal(report.exercise.clicked.state.behavior, 'reacting');
    const identity = report.exercise.initial.snapshot;
    first.child.kill('SIGKILL');
    await first.closed;
    const second = launch(directory, 'exercise');
    checkExercise(await second.ready as ExercisedEgg, identity);
    assert.equal((await second.closed).code, 0);
    assert.deepEqual(loadOrCreateEgg(directory), identity);
    const db = new DatabaseSync(petDatabasePath(directory), { readOnly: true });
    assert.equal(db.prepare('SELECT count(*) AS n FROM egg_care').get()?.n, 2);
    db.close();
  } finally { if (first.child.exitCode === null) first.child.kill('SIGKILL'); }
});

test('care app: mouse hold/stroke vs move, cancel, departure, reload, write failure and restart', desktopTest, async t => {
  const directory = workspace(t);
  const first = launch(directory, 'care');
  const result = await first.ready as { snapshot: unknown; exercise: { kinds: string[]; life: { elapsed_ms: number }; state: { behavior: string } } };
  assert.equal((await first.closed).code, 0);
  assert.deepEqual(result.exercise.kinds, ['stroke', 'stroke', 'touch']);
  assert.equal(result.exercise.state.behavior, 'idle');
  const second = launch(directory);
  const restored = await second.ready as { snapshot: unknown; state: { behavior: string } };
  assert.equal((await second.closed).code, 0);
  assert.deepEqual(restored.snapshot, result.snapshot);
  assert.equal(restored.state.behavior, 'idle');
  const db = new DatabaseSync(petDatabasePath(directory), { readOnly: true });
  assert.deepEqual(db.prepare('SELECT kind FROM egg_care ORDER BY id').all().map(row => row.kind), ['stroke', 'stroke', 'touch']);
  assert.ok(Number(db.prepare('SELECT elapsed_ms FROM egg_life').get()?.elapsed_ms) >= result.exercise.life.elapsed_ms);
  db.close();
});
