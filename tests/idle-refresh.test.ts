import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { TimerService } from '../src/assistant/timer';
import { ReminderService } from '../src/assistant/reminders';
import { FollowupService } from '../src/assistant/followup';
import { PanelController } from '../src/assistant/panel-controller';
import { TimerRepository } from '../src/storage/timer-repository';
import { ScheduleRepository } from '../src/storage/schedule-repository';
import { FollowupRepository } from '../src/storage/followup-repository';
import { RefreshGate } from '../src/main/refresh-gate';

// Main-process idle CPU (2026-10-21): change markers, validated-row reuse, sync skip and the refresh gate.
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
function insertSchedule(store: ScheduleRepository, id: string, dueAt: number, createdAt: number) {
  const offset = -new Date(dueAt).getTimezoneOffset();
  const localDateTime = new Date(dueAt + offset * 60000).toISOString().slice(0, 16).replace('T', ' ');
  store.insert({ id, kind: 'reminder', content: `검사 일정 ${id}`, dueAt, localDateTime, timeZone: zone, utcOffsetMinutes: offset }, createdAt);
}
function directory(t: test.TestContext) {
  const dir = mkdtempSync(path.join(tmpdir(), 'jarvis-idle-refresh-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('store revisions change on writes, other connections and rollbacks, never on reads', t => {
  const dir = directory(t), now = 1_800_000_000_000;
  const timers = new TimerRepository(dir), schedules = new ScheduleRepository(dir), followups = new FollowupRepository(dir);
  const other = new ScheduleRepository(dir);
  t.after(() => { timers.close(); schedules.close(); followups.close(); other.close(); });
  const t0 = timers.revision();
  timers.all(); assert.equal(timers.revision(), t0);
  timers.insert('a', now); assert.notEqual(timers.revision(), t0);
  const t1 = timers.revision();
  assert.equal(timers.acknowledge('a'), false, 'a no-op update');
  assert.equal(timers.revision(), t1);
  const s0 = schedules.revision();
  insertSchedule(other, 's1', now + 3_600_000, now);
  assert.notEqual(schedules.revision(), s0, 'a commit by another connection');
  assert.deepEqual(schedules.all().map(row => row.id), ['s1']);
  const f0 = followups.revision();
  assert.throws(() => followups.transaction(() => { throw new Error('fixture rollback'); }));
  assert.notEqual(followups.revision(), f0);
});

test('validated rows are reused until a change, frozen, and never leak an uncommitted rollback', t => {
  const dir = directory(t); let now = 1_800_000_000_000;
  const store = new FollowupRepository(dir);
  const service = new FollowupService(store, () => now);
  t.after(() => service.dispose());
  service.register({ kind: 'timer', id: 'a', title: 'a', dueAt: now });
  const first = store.all(), second = store.all();
  assert.notEqual(first, second, 'a fresh array each call');
  assert.equal(first[0], second[0], 'the same validated record while nothing changed');
  assert.ok(Object.isFrozen(first[0]) && Object.isFrozen(first[0].rounds[0]));
  assert.throws(() => { (first[0] as { title: string }).title = 'changed'; }, TypeError);
  assert.throws(() => store.transaction(() => {
    store.save({ ...structuredClone(first[0]), title: 'uncommitted' });
    assert.equal(store.all()[0].title, 'uncommitted');
    throw new Error('fixture rollback');
  }));
  assert.equal(store.all()[0].title, 'a', 'rolled-back rows are read again');
  // Services that update records still work on frozen reads (not-yet reminder round through tick()).
  assert.equal(service.acknowledge({ kind: 'timer', id: 'a' }, 0), true);
  assert.equal(service.notYet({ kind: 'timer', id: 'a' }, 0, 60_000), true);
  now += 60_000;
  assert.deepEqual(service.tick().map(notice => notice.round), [1]);
  assert.equal(store.all()[0].round, 1);

  const schedules = new ScheduleRepository(dir);
  t.after(() => schedules.close());
  insertSchedule(schedules, 's1', now + 3_600_000, now);
  const rows = schedules.all();
  assert.equal(rows[0], schedules.all()[0]);
  assert.ok(Object.isFrozen(rows[0]));
  assert.equal(schedules.due('s1', 'on-time'), true);
  assert.equal(schedules.all()[0].status, 'due');
});

function assistant(t: test.TestContext, history = 0) {
  const dir = directory(t); let now = 1_800_000_000_000;
  const seed = new ScheduleRepository(dir);
  for (let i = 0; i < history; i++) {
    const due = now - (i + 1) * 86_400_000;
    insertSchedule(seed, `h${i}`, due, due - 3_600_000); seed.due(`h${i}`, 'on-time'); seed.acknowledge(`h${i}`);
  }
  seed.close();
  const timers = new TimerService(new TimerRepository(dir), { wall: () => now, monotonic: () => now }, report => report('failed'), () => {});
  const schedules = new ReminderService(new ScheduleRepository(dir), () => now, undefined, () => {});
  const followups = new FollowupService(new FollowupRepository(dir), () => now);
  const controller = new PanelController(timers, schedules, followups, () => 'baby', () => {}, async () => ({ ok: false, message: 'test' }), () => now);
  t.after(() => { timers.dispose(); schedules.dispose(); followups.dispose(); });
  let registers = 0;
  const register = followups.register.bind(followups);
  followups.register = (...args) => { registers++; return register(...args); };
  return { dir, timers, schedules, followups, controller, get now() { return now; }, advance(ms: number) { now += ms; },
    get registers() { return registers; }, schedule(id: string, dueAt: number) {
      // Same store file, separate connection: the app's repository sees it through data_version.
      const extra = new ScheduleRepository(dir); insertSchedule(extra, id, dueAt, now); extra.close();
    } };
}

test('sync re-registers past items only after a store change', t => {
  const f = assistant(t, 30);
  f.controller.sync();
  assert.equal(f.registers, 30, 'first pass registers every past item');
  assert.equal(f.followups.records().length, 30);
  for (let i = 0; i < 5; i++) f.controller.sync();
  f.controller.state(); f.controller.attention();
  assert.equal(f.registers, 30, 'unchanged stores skip the per-item loop');
  f.schedule('next', f.now + 1000); f.advance(1000); f.schedules.tick();
  f.controller.sync();
  assert.equal(f.registers, 61, 'a newly due item triggers one full pass');
  assert.equal(f.followups.records().length, 31);
  f.controller.sync();
  assert.equal(f.registers, 61);
});

// Simulate the app's 0.5-second tick with the gate; the gated view must always equal a fresh read.
// The boundary check uses a long forced-pass limit so it cannot hide a missed change by coinciding with it.
function simulate(t: test.TestContext, maxIdleMs = 3_600_000) {
  const f = assistant(t, 20), gate = new RefreshGate(maxIdleMs);
  let full = 0, shown: unknown;
  const view = () => {
    const state = f.controller.state();
    return { attention: f.controller.attention(), card: state.card && { id: state.card.id, round: state.card.round, completed: state.card.completed },
      items: state.items.map(({ remainingMs, ...item }) => item) };
  };
  const key = () => f.controller.revision();
  const refresh = () => {
    if (gate.canSkip(f.timers.counting(), f.now, f.now, key)) return;
    full++; f.controller.sync(); shown = view();
    gate.shown(key(), f.controller.nextChangeAt(), f.now);
  };
  const tick = () => {
    f.timers.tick(); f.schedules.tick(); f.controller.sync(); f.followups.tick(); refresh();
    assert.deepEqual(shown, view(), `gated view is stale at ${f.now}`);
  };
  const run = (ms: number) => { for (let at = 0; at < ms; at += 500) { f.advance(500); tick(); } };
  return { f, tick, run, get full() { return full; } };
}

test('idle ticks skip the full refresh but never miss a time-based change', t => {
  const s = simulate(t), { f } = s;
  s.tick();
  const start = s.full;
  s.run(30_000);
  assert.equal(s.full, start, 'nothing stored or time-based changed');
  // A schedule 10 minutes ahead: 3-minute attention window, due, then the result card two minutes later.
  f.schedule('soon', f.now + 600_000);
  s.run(600_000 + 120_000 + 1000);
  const card = f.controller.state().card;
  assert.equal(card?.id, 'soon');
  assert.ok(s.full < 200, `full refreshes stay rare (${s.full})`);
  // Done opens a five-second undo; its end is a time-based change too.
  assert.equal(f.followups.acknowledge({ kind: 'reminder', id: 'soon' }, 0), true);
  assert.equal(f.followups.done({ kind: 'reminder', id: 'soon' }, 0), true);
  s.run(6000);
  assert.equal(f.controller.state().card, null);
  // A not-yet answer comes back as a reminder round without any user action.
  f.schedule('later', f.now + 1000); s.run(1000 + 120_000 + 500);
  assert.equal(f.followups.acknowledge({ kind: 'reminder', id: 'later' }, 0), true);
  assert.equal(f.followups.notYet({ kind: 'reminder', id: 'later' }, 0, 300_000), true);
  s.run(301_000);
  assert.equal(f.controller.state().card?.round, 1);
});

// A4 (D-088): a missed round opens its card on the pass that first processes it, not two minutes later.
test('a reminder missed while the Mac slept shows its card on the first tick after waking', t => {
  const s = simulate(t), { f } = s;
  s.tick();
  // Asleep: the clock jumps with no ticks, so the first tick after waking processes the reminder late.
  f.schedule('slept', f.now + 60_000); f.advance(600_000); s.tick();
  assert.equal(f.controller.state().card?.id, 'slept');
  // A stall under a minute is not a missed round: the usual two-minute wait stays.
  f.schedule('stalled', f.now + 500); f.advance(500 + 30_000); s.tick();
  assert.equal(f.followups.records().find(row => row.id === 'stalled')?.cardAt, f.now + 120_000);
});

test('a reminder missed while the app was closed shows its card at the first sync after launch', t => {
  const dir = directory(t), now = 1_800_000_000_000;
  const seed = new ScheduleRepository(dir); insertSchedule(seed, 'closed', now - 3_600_000, now - 7_200_000); seed.close();
  const timers = new TimerService(new TimerRepository(dir), { wall: () => now, monotonic: () => now }, report => report('failed'), () => {});
  const schedules = new ReminderService(new ScheduleRepository(dir), () => now, undefined, () => {});
  const followups = new FollowupService(new FollowupRepository(dir), () => now);
  const controller = new PanelController(timers, schedules, followups, () => 'baby', () => {}, async () => ({ ok: false, message: 'test' }), () => now);
  t.after(() => { timers.dispose(); schedules.dispose(); followups.dispose(); });
  assert.equal(schedules.views()[0].reason, 'recovered');
  controller.sync();
  assert.equal(controller.state().card?.id, 'closed');
});

test('a counting timer refreshes every tick and the monotonic limit forces a pass', t => {
  const s = simulate(t, 60_000), { f } = s;
  s.tick();
  assert.equal(f.timers.submit('t1', '10초 타이머').ok, true);
  const before = s.full;
  s.run(5000);
  assert.equal(s.full - before, 10, 'one full refresh per tick while counting');
  s.run(10_000);
  const idle = s.full;
  s.run(50_000);
  assert.equal(s.full, idle, 'idle after the timer is due');
  s.run(10_000);
  assert.equal(s.full, idle + 1, 'one pass after a minute without changes');
  const gate = new RefreshGate(60_000);
  gate.shown('k', Infinity, 1000);
  assert.equal(gate.canSkip(false, 0, 2000, () => 'k'), true);
  assert.equal(gate.canSkip(false, 0, 2000, () => 'other'), false);
  assert.equal(gate.canSkip(false, 0, 2000, () => undefined), false);
  assert.equal(gate.canSkip(true, 0, 2000, () => 'k'), false);
  gate.reset();
  assert.equal(gate.canSkip(false, 0, 2000, () => 'k'), false);
});
