import assert from 'node:assert/strict';
import test from 'node:test';
import { MORNING, MorningGuidance, type MorningHistory } from '../src/pet/morning-guidance';

const MIN = 60_000;
const date = (day: number, hour = 7, minute = 0) => new Date(2026, 10, day, hour, minute).getTime();
function fixture(launchDay = 19) {
  let history: MorningHistory | undefined;
  let now = date(launchDay);
  let elapsed = 0;
  let settings: { on: boolean } | null = { on: true };
  let work = true, checks = 0, writes = 0, errors = 0, writeFails = false;
  const gestures: Array<number | null> = [];
  const source = {
    settings: () => settings, history: () => history,
    eligible: () => { checks++; return work; },
    save: (next: MorningHistory) => { if (writeFails) throw Error('fixture'); writes++; history = next; },
    gesture: (value: number | null) => gestures.push(value),
    reportFailure: () => { errors++; },
  };
  let rule = new MorningGuidance(source, elapsed);
  const step = (wall: number, overrides: Partial<Parameters<MorningGuidance['step']>[0]> = {}) => {
    elapsed += wall - now; now = wall;
    rule.step({ now, elapsed, screenAvailable: true, idleSeconds: 10, calm: true, pressed: false, ...overrides });
  };
  return {
    get rule() { return rule; }, get checks() { return checks; }, get writes() { return writes; },
    get errors() { return errors; }, history: () => history, gestures, step,
    paint: () => rule.painted(gestures.at(-1)!), wake: () => rule.wake(elapsed),
    take: () => rule.take(now), restart: () => { rule = new MorningGuidance(source, elapsed); },
    settings: (next: typeof settings) => { settings = next; }, work: (next: boolean) => { work = next; },
    failWrite: () => { writeFails = true; },
  };
}

test('first screen use after 7, both five-minute waits, and input/away checks precede any list read', () => {
  const f = fixture();
  f.step(date(19, 6, 59), { idleSeconds: 0 });
  f.step(date(19), { idleSeconds: 10 }); // Last input was before 7.
  f.step(date(19, 7, 9), { idleSeconds: 120 });
  f.step(date(19, 7, 10), { idleSeconds: 0 });
  f.step(date(19, 7, 15) - 1);
  f.step(date(19, 7, 15), { idleSeconds: 4 });
  f.step(date(19, 7, 15) + 1000, { calm: false });
  f.step(date(19, 7, 15) + 2000, { pressed: true });
  f.step(date(19, 7, 15) + 3000, { screenAvailable: false });
  f.settings(null);
  f.step(date(19, 7, 15) + 4000);
  f.settings({ on: false });
  f.step(date(19, 7, 15) + 5000);
  assert.equal(f.checks, 0);
  f.settings({ on: true });
  f.step(date(19, 7, 15) + 6000); f.wake();
  f.step(date(19, 7, 20) + 5999);
  assert.deepEqual(f.gestures, [1, null]);
  assert.equal(f.history()?.passes, 0);
  f.step(date(19, 23));
  assert.equal(f.checks, 1);
});

test('empty eligibility is throttled, a painted gesture can pass only once today even after restart', () => {
  const f = fixture();
  f.step(date(19), { idleSeconds: 0 });
  f.work(false);
  f.step(date(19, 7, 5));
  for (let second = 1; second < 60; second++) f.step(date(19, 7, 5) + second * 1000);
  assert.equal(f.checks, 1);
  f.work(true);
  f.step(date(19, 7, 6)); f.paint();
  f.step(date(19, 7, 6) + MORNING.duration);
  assert.deepEqual(f.gestures, [1, null]);
  assert.equal(f.history()?.passes, 1);
  f.restart();
  f.step(date(19, 9)); f.step(date(19, 10));
  assert.equal(f.checks, 2);
  assert.equal(f.writes, 2);
});

test('unpainted, obscured, pressed at expiry, and interrupted gestures never count as passing', () => {
  const interruptions = [{}, { calm: false }, { pressed: true }, { idleSeconds: 120 }, { screenAvailable: false }];
  for (const [index, condition] of interruptions.entries()) {
    const f = fixture();
    f.step(date(19), { idleSeconds: 0 }); f.step(date(19, 7, 5));
    if (index !== 0) f.paint();
    f.step(date(19, 7, 5) + MORNING.duration, condition);
    assert.deepEqual(f.gestures, [1, null]);
    assert.equal(f.history()?.passes, 0);
  }
  const f = fixture();
  f.failWrite(); f.step(date(19), { idleSeconds: 0 }); f.step(date(19, 7, 5));
  assert.equal(f.errors, 1);
  assert.deepEqual(f.gestures, []);
});

test('two passes rest only this guidance for four days across restart, and viewing resets the streak', () => {
  const f = fixture();
  for (const day of [19, 20]) {
    f.step(date(day), { idleSeconds: 0 }); f.step(date(day, 7, 5)); f.paint();
    f.step(date(day, 7, 5) + MORNING.duration);
  }
  const restUntil = date(20, 7, 5) + MORNING.duration + MORNING.rest;
  assert.deepEqual(f.history(), { shownOn: '2026-11-20', passes: 2, restUntil });
  f.restart();
  f.step(date(21), { idleSeconds: 0 }); f.step(date(21, 9));
  f.step(date(24), { idleSeconds: 0 }); f.step(restUntil - 1);
  assert.equal(f.checks, 2);
  f.step(restUntil); f.paint();
  const viewed = f.take();
  assert.ok(viewed);
  assert.equal(f.history()?.passes, 2, 'click alone does not count');
  viewed();
  assert.deepEqual(f.history(), { shownOn: '2026-11-24', passes: 0, restUntil: null });
  f.step(date(25), { idleSeconds: 0 }); f.step(date(25, 7, 5)); f.paint();
  f.step(date(25, 7, 5) + MORNING.duration);
  assert.equal(f.history()?.passes, 1);
  assert.equal(MORNING.warmup, 5 * MIN);
});
