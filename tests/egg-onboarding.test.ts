import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { EggOnboarding } from '../src/main/egg-onboarding';
import { OnboardingRepository } from '../src/storage/onboarding-repository';
import { TimerRepository } from '../src/storage/timer-repository';
import { TimerService } from '../src/assistant/timer';
import { ReminderService } from '../src/assistant/reminders';
import { ScheduleRepository } from '../src/storage/schedule-repository';
import { createSnapshot, snapshotDirectory } from '../src/storage/snapshots';
import type { SystemDelivery } from '../src/shared/timer';
import { seedProfile } from './fixtures/backup-seed';

function setup(t: test.TestContext) {
  const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-guide-test-'));
  seedProfile(directory);
  const store = new OnboardingRepository(directory);
  let now = new Date(2026, 10, 20, 10).getTime();
  let scene = false;
  let egg = true;
  let reads = 0;
  let delivery: SystemDelivery = 'shown';
  const openTimers = () => new TimerService(new TimerRepository(directory), { wall: () => now, monotonic: () => now },
    report => report(delivery), () => {});
  let timer = openTimers();
  const schedule = new ReminderService(new ScheduleRepository(directory), () => now, undefined, () => {});
  t.after(() => { timer.dispose(); schedule.dispose(); rmSync(directory, { recursive: true, force: true }); });
  const open = (fresh = false) => new EggOnboarding(store, fresh, {
    timer: id => { reads++; return timer.record(id); },
    schedule: id => { reads++; return schedule.oneTimeRecord(id); },
    cancel: async action => action.kind === 'timer' ? timer.cancel(action.id) : schedule.cancel(action.id),
    available: () => !scene, atEggStage: () => egg, changed: () => {}, failure: () => assert.fail('연결 검사 중 저장 실패'),
  });
  return { directory, store, timer, schedule, open, reads: () => reads, scene: (value: boolean) => { scene = value; },
    grown: (value: boolean) => { egg = !value; },
    delivery: (value: SystemDelivery) => { delivery = value; },
    restartTimers: (elapsed: number) => { timer.dispose(); now += elapsed; timer = openTimers(); return timer; },
    tick: (ms: number) => { now += ms; timer.tick(); schedule.tick(); } };
}

test('fresh offer survives restart, shows once, and manual menu still opens it', async t => {
  const fixture = setup(t);
  const existing = fixture.open();
  existing.offer();
  assert.equal(existing.view(), null);
  assert.match(fixture.open(true).menuLabel, /첫 사용/);
  const fresh = fixture.open();
  fixture.grown(true);
  fresh.offer();
  assert.equal(fresh.view(), null);
  assert.match(fresh.menuLabel, /안내 시작/);
  fixture.grown(false);
  fresh.offer();
  assert.equal(fresh.view()?.step, 'offer');
  await fresh.act('later');
  const restarted = fixture.open();
  restarted.offer();
  assert.equal(restarted.view(), null);
  restarted.open();
  assert.equal(restarted.view()?.step, 'offer');
});

test('a stored timer is recovered after interruption and a shown signal alone never advances the guide', async t => {
  const { timer, open, tick, reads } = setup(t);
  let guide = open();
  guide.open();
  await guide.act('start');
  await guide.act('input-ready');
  const id = (await guide.act('arm'))!.armedId!;
  assert.ok(guide.accepts(id, 'timer'));
  assert.equal((await guide.act('seen'))?.step, 'timer');
  assert.ok(timer.submit(id, '차 10초 타이머').ok);
  guide = open(); guide.open(); // Interrupted between item write and progress update.
  assert.equal(guide.view()?.step, 'waiting');
  tick(10_000); guide.timerChanged(id);
  assert.equal(guide.view()?.step, 'waiting');
  assert.equal(guide.view()?.timerEnded, true);
  const before = reads();
  for (let i = 0; i < 120; i++) { guide.view(); guide.timerChanged('ordinary-timer'); }
  assert.equal(reads(), before, 'cached views and unrelated events do not read the stores');
  guide.hide();
  guide.timerChanged(id, true);
  guide = open(); guide.open();
  assert.equal(guide.view()?.step, 'schedule');
});

test('retry reserves a different timer, cleanup leaves ordinary items and optional table survives a snapshot', async t => {
  const { directory, timer, schedule, open, scene, tick, store } = setup(t);
  const guide = open();
  guide.open(); await guide.act('start'); await guide.act('input-ready');
  const first = (await guide.act('arm'))!.armedId!;
  timer.submit(first, '차 1초 타이머');
  guide.registered(first, 'timer');
  tick(1000); guide.timerChanged(first);
  await guide.act('retry');
  const second = (await guide.act('arm'))!.armedId!;
  assert.notEqual(second, first);
  timer.submit(second, '15 초 타이머');
  guide.registered(second, 'timer');
  assert.equal((await guide.act('seen'))?.step, 'waiting');
  tick(15_000); guide.timerChanged(second);
  await guide.act('seen');
  assert.ok(timer.submit('normal-timer', '15 초 타이머').ok);
  const id = (await guide.act('arm'))!.armedId!;
  assert.ok(schedule.preview(id, '내일 15:00에 차 마시기 알람해줘').ok);
  assert.equal((await guide.act('listed', id))?.step, 'schedule');
  assert.ok(schedule.confirm(id).ok);
  guide.registered(id, 'schedule');
  assert.equal((await guide.act('listed', 'different-id'))?.step, 'list');
  scene(true);
  assert.equal(await guide.act('listed', id), null);
  scene(false);
  assert.equal((await guide.act('listed', id))?.step, 'cancel');
  assert.equal(guide.view()?.step, 'cancel');
  assert.ok(schedule.cancel(id).ok);
  guide.itemChanged(id);
  assert.equal(guide.view()?.step, 'cleanup');
  assert.equal(guide.view()?.canClean, true);
  const now = new Date(2026, 10, 20, 10).getTime();
  const snapshot = path.join(snapshotDirectory(directory), createSnapshot(directory, 'quit', now, '0.1.0'));
  assert.deepEqual(new OnboardingRepository(snapshot).read('egg'), store.read('egg'));
  assert.equal((await guide.act('clean'))?.step, 'finished');
  assert.equal(timer.record(first)?.status, 'cancelled');
  assert.equal(timer.record(second)?.status, 'cancelled');
  assert.equal(timer.record('normal-timer')?.status, 'pending');
  assert.equal(schedule.oneTimeRecord(id)?.status, 'cancelled');
});

test('skipping can keep a real practice item while replay starts a clean guide', async t => {
  const { timer, open } = setup(t);
  let guide = open();
  guide.open(); await guide.act('start'); await guide.act('input-ready');
  const id = (await guide.act('arm'))!.armedId!;
  timer.submit(id, '20초 타이머 휴식');
  guide.registered(id, 'timer');
  assert.equal((await guide.act('seen'))?.step, 'waiting');
  await guide.act('skip');
  assert.equal(guide.view()?.canClean, true);
  await guide.act('keep');
  guide = open(); guide.open();
  assert.equal(guide.view()?.step, 'skipped');
  await guide.act('start'); await guide.act('input-ready');
  assert.notEqual((await guide.act('arm'))?.armedId, id);
  await guide.act('skip');
  assert.equal(guide.view()?.canClean, false);
  await guide.act('clean');
  assert.equal(timer.record(id)?.status, 'pending');
});

test('a late delivery failure blocks an already drawn seen button and a stale native click', async t => {
  const { directory, timer, open, tick } = setup(t);
  const guide = open();
  guide.open(); await guide.act('start'); await guide.act('input-ready');
  const id = (await guide.act('arm'))!.armedId!;
  assert.ok(timer.submit(id, '차 1초 타이머').ok);
  guide.registered(id, 'timer');
  tick(1000); guide.timerChanged(id);
  assert.equal(guide.view()?.timerEnded, true);
  assert.equal(guide.view()?.timerUnavailable, false);

  const repository = new TimerRepository(directory);
  try { repository.delivery(id, 'failed'); } finally { repository.close(); }
  assert.equal((await guide.act('seen'))?.step, 'waiting');
  assert.equal(guide.view()?.timerUnavailable, true);
  guide.timerChanged(id, true);
  assert.equal(guide.view()?.step, 'waiting');
});

test('unsupported delivery and an expired offline timer remain available for retry after reopening', async t => {
  const { timer, open, tick, delivery, restartTimers } = setup(t);
  let guide = open();
  guide.open(); await guide.act('start'); await guide.act('input-ready');
  const unsupported = (await guide.act('arm'))!.armedId!;
  assert.ok(timer.submit(unsupported, '차 1초 타이머').ok);
  guide.registered(unsupported, 'timer');
  delivery('unsupported'); tick(1000);
  guide = open(); guide.open();
  assert.equal(guide.view()?.timerUnavailable, true);
  assert.equal((await guide.act('seen'))?.step, 'waiting');
  guide.timerChanged(unsupported, true);
  assert.equal(guide.view()?.step, 'waiting');

  await guide.act('retry');
  const offline = (await guide.act('arm'))!.armedId!;
  assert.ok(timer.submit(offline, '차 1초 타이머').ok);
  guide.registered(offline, 'timer');
  const reopenedTimer = restartTimers(1000);
  assert.equal(reopenedTimer.record(offline)?.reason, 'recovered');
  guide = open(); guide.open();
  assert.equal(guide.view()?.timerEnded, true);
  assert.equal(guide.view()?.timerUnavailable, true);
  assert.equal((await guide.act('seen'))?.step, 'waiting');
  guide.timerChanged(offline, true);
  assert.equal(guide.view()?.step, 'waiting');
  assert.equal((await guide.act('retry'))?.step, 'timer');
});
