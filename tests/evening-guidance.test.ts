import assert from 'node:assert/strict';
import test from 'node:test';
import { EveningGuidance, eveningSlot } from '../src/pet/evening-guidance';
import { afterEveningSlot, type EveningSlot } from '../src/pet/growth';
import { MORNING, type GuidanceFrame } from '../src/pet/morning-guidance';

const at = (hour: number, minute = 0, day = 20) => new Date(2026, 10, day, hour, minute).getTime();

function setup() {
  let last: EveningSlot | undefined;
  let pending: EveningSlot | undefined;
  let transmission: 'sent' | 'not-sent' | 'throw' = 'sent';
  let elapsed = 10_000;
  let enabled = true;
  let remaining = true;
  let fail = false;
  let failures = 0;
  let reads = 0;
  const gestures: (number | null)[] = [];
  const slots: EveningSlot[] = [];
  const start = () => new EveningGuidance({
    enabled: () => enabled, lastSlot: () => pending ?? last, eligible: () => { reads++; return remaining; },
    reserve: slot => {
      if (fail) throw new Error('synthetic storage failure');
      if (!afterEveningSlot(slot, pending ?? last)) return false;
      last = pending ?? last;
      pending = slot;
      slots.push(slot);
      return true;
    },
    settle: (slot, delivery) => {
      assert.deepEqual(slot, pending);
      if (delivery === 'painted') last = pending;
      pending = undefined;
    },
    gesture: token => {
      if (token !== null && transmission === 'not-sent') return false;
      if (token !== null && transmission === 'throw') throw new Error('unknown delivery');
      gestures.push(token);
      return true;
    },
    reportFailure: () => { failures++; },
  });
  let guidance = start();
  return {
    gestures, slots,
    get guidance() { return guidance; }, get elapsed() { return elapsed; },
    get last() { return last; }, get pending() { return pending; },
    get reads() { return reads; }, get failures() { return failures; },
    restart() { guidance = start(); },
    enable(value: boolean) { enabled = value; },
    remaining(value: boolean) { remaining = value; },
    fail(value: boolean) { fail = value; },
    transmit(value: typeof transmission) { transmission = value; },
    step(now: number, options: Partial<GuidanceFrame> = {}, advance = 1000, snoozeGestureUntil = 0) {
      elapsed += advance;
      guidance.step({ now, elapsed, idleSeconds: 12, screenAvailable: true, calm: true, pressed: false, ...options }, snoozeGestureUntil);
    },
  };
}

test('only the four live evening slots; reopen, repeated local hours and midnight do not duplicate them', () => {
  const f = setup();
  f.step(at(18, 59));
  for (const hour of [19, 20, 21, 22]) {
    const now = at(hour, hour === 22 ? 0 : 12);
    f.step(now);
    const token = f.gestures.at(-1)!;
    assert.ok(token < 0);
    f.guidance.painted(token);
    assert.equal(f.guidance.take(now, f.elapsed), true);
    assert.equal(f.guidance.take(now, f.elapsed), false);
    f.restart();
    f.step(at(hour, 50));
    assert.equal(f.slots.length, hour - 18);
  }
  f.step(at(21, 45)); f.step(at(23)); f.step(at(0, 0, 21));
  assert.deepEqual(f.slots.map(slot => slot.hour), [19, 20, 21, 22]);
  f.step(at(19, 25, 21));
  assert.deepEqual(f.slots.at(-1), { day: '2026-11-21', hour: 19 });
});

test('away, sleeping or busy, locked, pressing, and proposals off skip reads; missed hours never catch up', () => {
  const f = setup();
  f.step(at(19), { idleSeconds: MORNING.idleLimit });
  f.step(at(19, 5), { idleSeconds: MORNING.quietSeconds - 1 });
  f.step(at(19, 30), { calm: false });
  f.step(at(20), { screenAvailable: false });
  f.step(at(20, 10), { pressed: true });
  f.enable(false); f.step(at(21));
  assert.equal(f.reads, 0);
  f.enable(true);
  f.guidance.wake(f.elapsed);
  f.step(at(21, 57));
  assert.equal(f.reads, 0);
  f.step(at(22), {}, MORNING.warmup);
  assert.deepEqual(f.slots.map(slot => slot.hour), [22]);
  f.step(at(23));
  assert.equal(f.guidance.offering, false);
});

test('a gesture needs its own rendered token, current slot and pending checks at click time', () => {
  const f = setup();
  f.step(at(19));
  f.guidance.painted(1); // An old morning acknowledgment.
  assert.equal(f.guidance.take(at(19), f.elapsed), false);
  f.step(at(20, 59));
  f.guidance.painted(f.gestures.at(-1)!);
  assert.equal(f.guidance.take(at(21), f.elapsed), false);
  f.step(at(21));
  f.guidance.painted(f.gestures.at(-1)!);
  f.remaining(false);
  assert.equal(f.guidance.take(at(21), f.elapsed), false);
  f.step(at(22));
  assert.equal(f.guidance.offering, false);
  assert.deepEqual(f.slots.map(slot => slot.hour), [19, 20, 21]);
});

test('an overlapping snooze postpones a new evening offer without spending its slot or cancelling an existing offer', () => {
  const f = setup();
  const now = at(20);
  const until = f.elapsed + 1600;
  f.step(now, {}, 1000, until);
  assert.equal(f.reads, 0);
  assert.deepEqual(f.slots, []);
  f.step(now + 600, {}, 600, until);
  const token = f.gestures.at(-1)!;
  assert.ok(token < 0);
  f.guidance.painted(token);
  f.step(now + 1100, {}, 500, f.elapsed + 1600);
  assert.equal(f.guidance.take(now + 1100, f.elapsed), true);
  assert.equal(f.slots.length, 1);
});

test('no repeated reads every tick and a failed reservation never shows a gesture', () => {
  const f = setup();
  f.fail(true);
  for (let i = 0; i < 30; i++) f.step(at(20));
  assert.equal(f.reads, 1); assert.equal(f.failures, 1);
  assert.deepEqual(f.gestures, []);
  f.fail(false);
  f.step(at(20), {}, MORNING.retry);
  assert.equal(f.guidance.offering, true);
  f.enable(false); f.step(at(20));
  assert.equal(f.guidance.offering, false);
  f.enable(true); f.step(at(20), {}, MORNING.retry);
  assert.equal(f.slots.length, 1);
});

test('travel uses local hour and date, suppressing duplicates after a backward date change', () => {
  const original = process.env.TZ;
  try {
    const now = Date.parse('2026-11-21T03:30:00Z');
    process.env.TZ = 'Asia/Seoul';
    assert.equal(eveningSlot(now), undefined);
    process.env.TZ = 'America/Los_Angeles';
    const slot = eveningSlot(now)!;
    assert.deepEqual(slot, { day: '2026-11-20', hour: 19 });
    assert.equal(afterEveningSlot(slot, { day: '2026-11-21', hour: 19 }), false);
    assert.equal(afterEveningSlot(slot, slot), false);
  } finally {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  }
});


test('22:00 permits a fresh offer until the minute changes; 22:01 and later do not start one', () => {
  const f = setup();
  for (const now of [at(22, 1), at(22, 15), at(22, 59), at(23)]) {
    assert.equal(eveningSlot(now), undefined);
    f.step(now);
  }
  assert.equal(f.reads, 0);
  const lastSecond = at(22) + 59_000;
  f.step(lastSecond);
  const token = f.gestures.at(-1)!;
  assert.ok(token < 0);
  f.guidance.painted(token);
  f.step(at(22, 1));
  assert.equal(f.guidance.take(at(22, 1), f.elapsed), true, 'an already displayed offer is still clickable');
  f.restart();
  f.step(at(22, 1));
  assert.equal(f.slots.length, 1);
});

test('a definitive pre-send failure can retry within 22:00 without spending the slot', () => {
  const f = setup();
  f.transmit('not-sent');
  f.step(at(22));
  assert.equal(f.pending, undefined);
  assert.equal(f.last, undefined);
  assert.equal(f.guidance.offering, false);
  assert.deepEqual(f.gestures, []);
  f.transmit('sent');
  f.step(at(22) + 1000);
  const key = f.gestures.at(-1)!;
  assert.equal(f.last, undefined, 'sending alone has not confirmed display');
  f.guidance.painted(key);
  assert.deepEqual(f.last, { day: '2026-11-20', hour: 22 });
  assert.equal(f.pending, undefined);
  assert.equal(f.guidance.take(at(22) + 1000, f.elapsed), true);
});

test('reload immediately after send ignores stale paint and clicks, suppresses replay, and allows the next hour', () => {
  const f = setup();
  f.step(at(19, 35));
  const oldToken = f.gestures.at(-1)!;
  assert.equal(f.pending?.hour, 19);
  assert.equal(f.last, undefined);
  f.guidance.interrupt(); // Renderer starts reloading after enqueue, before paint acknowledgment.
  f.guidance.painted(oldToken);
  assert.equal(f.guidance.take(at(19, 35), f.elapsed), false);
  f.step(at(19, 36), {}, MORNING.retry);
  f.restart();
  f.step(at(19, 37), {}, MORNING.retry);
  assert.deepEqual(f.slots.map(slot => slot.hour), [19]);
  f.step(at(20));
  const token = f.gestures.at(-1)!;
  assert.ok(token < 0);
  f.guidance.painted(token);
  assert.equal(f.guidance.take(at(20), f.elapsed), true);
  assert.deepEqual(f.slots.map(slot => slot.hour), [19, 20]);
});

test('a send exception is uncertain and cannot replay its slot after restart', () => {
  const f = setup();
  f.transmit('throw');
  f.step(at(20));
  assert.equal(f.pending?.hour, 20);
  assert.equal(f.last, undefined);
  assert.equal(f.guidance.offering, false);
  assert.equal(f.failures, 1);
  f.restart();
  f.transmit('sent');
  f.step(at(20, 30));
  assert.deepEqual(f.slots.map(slot => slot.hour), [20]);
  f.step(at(21));
  assert.deepEqual(f.slots.map(slot => slot.hour), [20, 21]);
});
