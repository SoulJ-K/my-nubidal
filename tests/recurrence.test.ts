import assert from 'node:assert/strict';
import test from 'node:test';
import { parseSchedule } from '../src/assistant/time-parser';
import { parseEditRequest } from '../src/assistant/edit-request';
import { describeDays, latestOccurrenceAtOrBefore, nextAfterOccurrence, nextOccurrence, takeRecurrencePrefix } from '../src/assistant/recurrence';

function inZone<T>(zone: string, work: () => T): T {
  const previous = process.env.TZ; process.env.TZ = zone;
  try { return work(); } finally { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; }
}
// 2026-09-26 09:00 is a Saturday.
const saturday9 = () => new Date(2026, 8, 26, 9).getTime();

test('repeat prefixes: 매일/평일/주말/매주 요일 are recognized, other repeats and mixed rules are refused', () => {
  assert.deepEqual(takeRecurrencePrefix('매일 오전 9시 약 알람'), { days: [0, 1, 2, 3, 4, 5, 6], rest: '오전 9시 약 알람', phrase: '매일' });
  assert.deepEqual(takeRecurrencePrefix('평일 18:30 퇴실체크 리마인더'), { days: [1, 2, 3, 4, 5], rest: '18:30 퇴실체크 리마인더', phrase: '평일' });
  assert.deepEqual(takeRecurrencePrefix('주말마다 10시 청소 리마인더'), { days: [0, 6], rest: '10시 청소 리마인더', phrase: '주말마다' });
  assert.deepEqual(takeRecurrencePrefix('주중 오후 1:15 점심 알람'), { days: [1, 2, 3, 4, 5], rest: '오후 1:15 점심 알람', phrase: '주중' });
  assert.deepEqual(takeRecurrencePrefix('매주 월수금 7시 운동 리마인더'), { days: [1, 3, 5], rest: '7시 운동 리마인더', phrase: '매주 월수금' });
  assert.deepEqual(takeRecurrencePrefix('매주 월요일, 수요일과 금요일 7시 운동 리마인더'), { days: [1, 3, 5], rest: '7시 운동 리마인더', phrase: '매주 월요일, 수요일과 금요일' });
  assert.deepEqual(takeRecurrencePrefix('운동 리마인더 매주 일요일 7시'), { days: [0], rest: '운동 리마인더 7시', phrase: '매주 일요일' });
  assert.equal(takeRecurrencePrefix('내일 오전 9시 약 알람'), null);
  for (const input of ['매월 1일 9시 알람', '반복 9시 알람', '매주 9시 알람', '매일 매주 월 9시 알람', '3일마다 9시 알람'])
    assert.ok('error' in (takeRecurrencePrefix(input) ?? {}), input);
  assert.equal(describeDays([0, 1, 2, 3, 4, 5, 6]), '매일'); assert.equal(describeDays([1, 2, 3, 4, 5]), '평일');
  assert.equal(describeDays([6, 0]), '주말'); assert.equal(describeDays([5, 1, 3]), '매주 월·수·금'); assert.equal(describeDays([0]), '매주 일');
});

test('next occurrence is the first allowed wall-clock time strictly after the reference', () => inZone('Asia/Seoul', () => {
  const rule = { days: [1, 3, 5] as (1 | 3 | 5)[], hour: 7, minute: 0 };
  const next = nextOccurrence(rule, saturday9())!;
  assert.equal(next.localDateTime, '2026-09-28 07:00'); assert.equal(next.utcOffsetMinutes, 540);
  assert.equal(nextOccurrence(rule, next.dueAt)!.localDateTime, '2026-09-30 07:00');
  // Same day later today when the time has not passed yet; tomorrow when it has.
  assert.equal(nextOccurrence({ days: [0, 1, 2, 3, 4, 5, 6], hour: 9, minute: 30 }, saturday9())!.localDateTime, '2026-09-26 09:30');
  assert.equal(nextOccurrence({ days: [0, 1, 2, 3, 4, 5, 6], hour: 9, minute: 0 }, saturday9())!.localDateTime, '2026-09-27 09:00');
  assert.equal(latestOccurrenceAtOrBefore(rule, saturday9())!.localDateTime, '2026-09-25 07:00');
  assert.equal(latestOccurrenceAtOrBefore({ days: [6], hour: 9, minute: 0 }, saturday9())!.localDateTime, '2026-09-26 09:00');
}));

test('DST gap and fold days are skipped instead of moved', () => inZone('America/New_York', () => {
  // 2026-03-08 02:30 does not exist; 2026-11-01 01:30 happens twice.
  const beforeGap = new Date(2026, 2, 7, 12).getTime();
  assert.equal(nextOccurrence({ days: [0, 1, 2, 3, 4, 5, 6], hour: 2, minute: 30 }, beforeGap)!.localDateTime, '2026-03-09 02:30');
  const beforeFold = new Date(2026, 9, 31, 12).getTime();
  assert.equal(nextOccurrence({ days: [0, 1, 2, 3, 4, 5, 6], hour: 1, minute: 30 }, beforeFold)!.localDateTime, '2026-11-02 01:30');
}));

test('parser builds a repeat draft with the first occurrence, asks for meridiem, and rejects dates in repeats', () => inZone('Asia/Seoul', () => {
  const now = saturday9();
  const daily = parseSchedule('a', '매일 오전 9시 약 알람', now);
  assert.equal(daily.ok, true); if (!daily.ok) return;
  assert.deepEqual(daily.draft.recurrence, { days: [0, 1, 2, 3, 4, 5, 6], hour: 9, minute: 0, label: '매일' });
  assert.equal(daily.draft.localDateTime, '2026-09-27 09:00'); assert.equal(daily.draft.kind, 'alarm'); assert.equal(daily.draft.content, '약');
  assert.match(daily.message, /다음 회차는 2026-09-27 09:00/);
  const weekly = parseSchedule('b', '매주 월수금 18:30 운동 리마인더', now);
  assert.equal(weekly.ok, true); if (!weekly.ok) return;
  assert.equal(weekly.draft.recurrence!.label, '매주 월·수·금'); assert.equal(weekly.draft.localDateTime, '2026-09-28 18:30');
  const ambiguous = parseSchedule('c', '평일 7시 출근 준비 알람', now);
  assert.equal(ambiguous.ok, false); if (ambiguous.ok) return;
  assert.deepEqual(ambiguous.clarification!.choices.map(c => c.input), ['평일 오전 7시 출근 준비 알람', '평일 오후 7시 출근 준비 알람']);
  const resolved = parseSchedule('c', ambiguous.clarification!.choices[0].input, now);
  assert.equal(resolved.ok, true); if (!resolved.ok) return; assert.equal(resolved.draft.localDateTime, '2026-09-28 07:00');
  for (const input of ['매일 내일 9시 약 알람', '매주 월 2026-10-01 9시 알람', '매일 9시', '매일 알람', '매월 1일 9시 알람'])
    assert.equal(parseSchedule('d', input, now).ok, false, input);
  // One-time requests are unchanged.
  const once = parseSchedule('e', '내일 오전 9시 약 알람', now);
  assert.equal(once.ok, true); if (!once.ok) return; assert.equal(once.draft.recurrence, undefined);
}));

import { mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ReminderService } from '../src/assistant/reminders';
import { PanelController } from '../src/assistant/panel-controller';
import { TimerService } from '../src/assistant/timer';
import { FollowupService } from '../src/assistant/followup';
import { TimerRepository } from '../src/storage/timer-repository';
import { FollowupRepository } from '../src/storage/followup-repository';
import { ScheduleRepository, scheduleDatabasePath } from '../src/storage/schedule-repository';
import type { ScheduleRecord } from '../src/shared/schedule';

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-recurrence-'));
  let now = saturday9(); let skipped: [string, number][] = [];
  const notified: string[] = [];
  let store: ScheduleRepository;
  const create = () => { store = new ScheduleRepository(directory);
    return new ReminderService(store, () => now, (row, report) => { notified.push(row.localDateTime); report('failed'); }, () => {},
      { child: () => true, onSkippedOccurrences: (id, n) => skipped.push([id, n]) }); };
  let service = create();
  t.after(() => { service.dispose(); rmSync(directory, { recursive: true, force: true }); });
  return { directory, notified, get service() { return service; }, get store() { return store; }, get skipped() { return skipped; },
    set(ms: number) { now = ms; }, advance(ms: number) { now += ms; }, restart(beforeOpen?: () => void) { service.dispose(); beforeOpen?.(); service = create(); },
    register(id: string, input: string) { assert.equal(service.preview(id, input).ok, true, input); assert.equal(service.confirm(id).ok, true, input); } };
}
const pendingOf = (rows: ScheduleRecord[], ruleId: string) => rows.filter(r => r.recurrence?.id === ruleId && r.status === 'pending');

test('changing repeat days and time together preserves links and history across restart', t => inZone('Asia/Seoul', () => {
  const f = fixture(t);
  f.set(new Date(2026, 8, 25, 17).getTime());
  f.register('check', '매일 18:30 퇴실 확인 리마인더');
  const url = 'https://example.test/check';
  const pending = () => pendingOf(f.service.records(), 'check')[0];
  const friday = pending();
  assert.ok(f.store.setPageUrl(friday, url, false));
  f.set(friday.dueAt);
  f.service.tick();
  const original = pending();
  assert.equal(original.localDateTime, '2026-09-26 18:30');
  const request = { id: original.id, kind: original.kind, dueAt: original.dueAt, days: '12345', clock: '17:45' };
  const preview = f.service.previewRepeatWeekly(request);
  assert.ok(preview.ok);
  assert.match(preview.message, /매일 18:30 → 평일 17:45[\s\S]*2026-09-28 17:45/);
  assert.equal(pending().id, original.id, 'preview leaves the current occurrence unchanged');
  const failUpdate = t.mock.method(f.store, 'changeWeeklyRecurrence', () => false);
  assert.throws(() => f.service.changeRepeatWeekly(preview.plan), /REPEAT_WEEKLY_CHANGE_FAILED/);
  assert.equal(pending().id, original.id);
  assert.equal(f.service.recurrences()[0].label, '매일');
  failUpdate.mock.restore();
  assert.ok(f.service.changeRepeatWeekly(preview.plan).ok);
  assert.equal(f.service.changeRepeatWeekly(preview.plan).ok, false);
  assert.equal(pending().id, 'check-20260928');
  assert.equal(f.service.records().find(row => row.id === friday.id)?.status, 'due');
  f.restart();
  const next = pending();
  assert.equal(next.localDateTime, '2026-09-28 17:45');
  assert.deepEqual(next.recurrence, { id: 'check', label: '평일' });
  assert.equal(f.store.pageUrl(next), url);
  assert.equal(f.store.autoOpenPages('check'), false);
  f.set(next.dueAt);
  f.service.tick();
  assert.equal(pending().localDateTime, '2026-09-29 17:45');
}));

test('keeping the first day preserves a one-off time and can still broaden to daily', t => inZone('Asia/Seoul', () => {
  const f = fixture(t);
  f.register('check', '매일 18:30 물 알람');
  const row = pendingOf(f.service.records(), 'check')[0];
  const once = f.service.previewRepeatTime({ ...row, clock: '19:00', scope: 'once' });
  assert.ok(once.ok && f.service.changeRepeatTime(once.plan).ok);
  const changed = pendingOf(f.service.records(), 'check')[0];
  const weekend = f.service.previewRepeatWeekly({ ...changed, days: '06', clock: '18:30' });
  assert.ok(weekend.ok && f.service.changeRepeatWeekly(weekend.plan).ok);
  assert.equal(pendingOf(f.service.records(), 'check')[0].localDateTime, '2026-09-26 19:00');
  f.set(changed.dueAt);
  assert.equal(f.service.previewRepeatWeekly({ ...changed, days: '12345', clock: '18:30' }).ok, false);
  f.service.tick();
  const sunday = pendingOf(f.service.records(), 'check')[0];
  const daily = f.service.previewRepeatWeekly({ ...sunday, days: '0123456', clock: '18:30' });
  assert.ok(daily.ok && f.service.changeRepeatWeekly(daily.plan).ok);
  assert.equal(pendingOf(f.service.records(), 'check')[0].localDateTime, '2026-09-27 18:30');
  f.register('monthly', '매월 28일 10:00 월간 확인 알람');
  const monthly = pendingOf(f.service.records(), 'monthly')[0];
  assert.match(f.service.previewRepeatWeekly({ ...monthly, days: '06', clock: '10:00' }).message, /주간 반복/);
}));

test('skipping Saturday does not push a newly selected Friday to the following Monday', t => inZone('Asia/Seoul', () => {
  const f = fixture(t);
  f.set(new Date(2026, 9, 16, 10).getTime());
  f.register('check', '주말 18:30 확인 알람');
  const pending = () => pendingOf(f.service.records(), 'check')[0];
  const saturday = pending();
  assert.equal(saturday.localDateTime, '2026-10-17 18:30');
  assert.ok(f.service.cancel(saturday.id).ok);
  // A saved row from before this fix carries the skipped Saturday as its creation time.
  const oldStore = new DatabaseSync(scheduleDatabasePath(f.directory));
  try {
    oldStore.prepare('UPDATE schedules SET created_at = ? WHERE id = ?').run(saturday.dueAt, pending().id);
  } finally { oldStore.close(); }
  const preview = f.service.previewRepeatWeekly({ ...pending(), days: '12345', clock: '17:30' });
  assert.ok(preview.ok);
  assert.match(preview.message, /다음 회차 2026-10-16 17:30/);
  assert.ok(f.service.changeRepeatWeekly(preview.plan).ok);
  assert.equal(pending().localDateTime, '2026-10-16 17:30');
  assert.ok(pending().createdAt < pending().dueAt);
  f.set(pending().dueAt);
  f.service.tick();
  assert.deepEqual(f.notified, ['2026-10-16 17:30']);
  assert.equal(pending().localDateTime, '2026-10-19 17:30');
  assert.equal(f.service.records().find(row => row.id === saturday.id)?.status, 'cancelled');
}));

test('an explicitly skipped day stays skipped in previews, subsequent scheduling and recovery', t => inZone('Asia/Seoul', () => {
  const at = (day: number, hour = 17, minute = 30) => new Date(2026, 9, day, hour, minute).getTime();
  for (const { restartAt, recovered, next, skipped } of [
    { restartAt: at(17, 20), recovered: '2026-10-16 17:30', next: '2026-10-18 17:30', skipped: [] },
    { restartAt: at(19, 10, 0), recovered: '2026-10-18 17:30', next: '2026-10-19 17:30', skipped: [['daily', 1]] },
  ]) {
    const f = fixture(t);
    f.set(at(15, 10, 0)); // Thursday, before the cancelled Saturday and the new Thursday/Friday.
    f.register('daily', '주말 18:30 확인 알람');
    const pending = () => pendingOf(f.service.records(), 'daily')[0];
    const saturday = pending();
    assert.ok(f.service.cancel(saturday.id).ok);
    const preview = f.service.previewRepeatWeekly({ ...pending(), days: '0123456', clock: '17:30' });
    assert.ok(preview.ok && f.service.changeRepeatWeekly(preview.plan).ok);
    assert.deepEqual(f.service.repeatPreviews([pending()], f.service.records()).get(pending().id)?.dates,
      [at(15), at(16), at(18)]);
    f.set(at(15));
    f.service.tick();
    assert.equal(pending().localDateTime, '2026-10-16 17:30');
    f.set(restartAt);
    f.restart();
    assert.ok(f.service.records().some(row => row.localDateTime === recovered && row.reason === 'recovered'));
    assert.deepEqual(f.skipped, skipped);
    assert.equal(f.service.records().find(row => row.id === saturday.id)?.status, 'cancelled');
    assert.equal(pending().localDateTime, next);
  }
}));

test('progress list shows upcoming dates only for the child and the active repeat’s fresh pending row', t => inZone('Asia/Seoul', () => {
  const f = fixture(t);
  let now = saturday9();
  let stage: 'egg' | 'baby' = 'baby';
  let child = false;
  t.mock.method(f.service, 'isChild', () => child);
  const timers = new TimerService(new TimerRepository(f.directory), { wall: () => now, monotonic: () => now }, report => report('failed'), () => {});
  const followups = new FollowupService(new FollowupRepository(f.directory), () => now);
  const panel = new PanelController(timers, f.service, followups, () => stage, () => {}, async () => ({ ok: false, message: 'test' }), () => now);
  t.after(() => { timers.dispose(); followups.dispose(); });
  f.register('daily', '매일 17:00 물 알람');
  f.register('once', '내일 오후 6시 청소 리마인더');
  assert.ok(panel.state().items.every(row => row.repeatPreview === undefined));
  child = true;
  stage = 'egg';
  assert.ok(panel.state().items.every(row => row.repeatPreview === undefined));
  stage = 'baby';
  const previewItems = () => panel.state().items.filter(row => row.repeatPreview);
  const dates = (days: number[]) => days.map(day => new Date(2026, 8, day, 17).getTime());
  const [first] = previewItems();
  assert.deepEqual(previewItems().map(row => row.id), ['daily-20260926']);
  assert.deepEqual(first.repeatPreview, { timeZone: 'Asia/Seoul', dates: dates([26, 27, 28]),
    weekly: { days: [0, 1, 2, 3, 4, 5, 6], clock: '17:00' } });
  assert.equal(previewItems()[0].repeatPreview, first.repeatPreview, 'unchanged lists reuse the computed dates');
  assert.equal(f.service.records().length, 2, 'reading the preview does not create future rows');

  f.register('unavailable', '매일 18:00 산책 리마인더');
  const rules = f.service.recurrences();
  const brokenRule = rules.find(rule => rule.id === 'unavailable')!;
  assert.ok('days' in brokenRule);
  const faultyDays = [...brokenRule.days];
  faultyDays.includes = () => { throw new Error('preview calculation failed'); };
  const readRules = t.mock.method(f.service, 'recurrences', () =>
    rules.map(rule => rule === brokenRule ? { ...rule, days: faultyDays } : rule));
  const isolated = panel.state();
  assert.equal(isolated.warning, undefined);
  const unavailable = isolated.items.find(row => row.id === 'unavailable-20260926');
  assert.deepEqual(unavailable?.repeatPreview, { timeZone: 'Asia/Seoul', dates: [new Date(2026, 8, 26, 18).getTime()] });
  assert.equal(unavailable?.canChangeRepeatTime, true);
  assert.equal(unavailable?.dueAt, new Date(2026, 8, 26, 18).getTime());
  assert.deepEqual(isolated.items.find(row => row.id === first.id)?.repeatPreview, first.repeatPreview);
  readRules.mock.mockImplementation(() => { throw new Error('preview rule read failed'); });
  const ruleReadFailure = panel.state();
  assert.equal(ruleReadFailure.warning, undefined);
  assert.deepEqual(ruleReadFailure.items.find(row => row.id === first.id)?.repeatPreview, { timeZone: 'Asia/Seoul', dates: dates([26]) });
  assert.equal(ruleReadFailure.items.find(row => row.id === 'once')?.repeatPreview, undefined);
  readRules.mock.restore();
  assert.ok(f.service.stopRecurrence('unavailable').ok);

  now = dates([26])[0];
  f.set(now);
  assert.deepEqual(previewItems(), [], 'an expired pending row is no longer a future occurrence');
  f.service.tick();
  assert.deepEqual(previewItems().map(row => row.id), ['daily-20260927']);
  assert.deepEqual(previewItems()[0].repeatPreview?.dates, dates([27, 28, 29]));
  assert.ok(f.service.cancel('daily-20260927').ok);
  assert.deepEqual(previewItems()[0].repeatPreview?.dates, dates([28, 29, 30]));
  assert.ok(f.service.stopRecurrence('daily').ok);
  assert.deepEqual(previewItems(), []);
}));

test('after a time-zone move across midnight, preview instants match the saved occurrence and the next two ticks', t => {
  const cases = [
    { from: 'Asia/Seoul', to: 'America/Los_Angeles', clock: '00:30', savedDate: '2026-09-27 00:30',
      dates: ['2026-09-26T08:30:00-07:00', '2026-09-28T00:30:00-07:00', '2026-09-29T00:30:00-07:00'] },
    { from: 'America/Los_Angeles', to: 'Asia/Seoul', clock: '23:30', savedDate: '2026-09-26 23:30',
      dates: ['2026-09-27T15:30:00+09:00', '2026-09-27T23:30:00+09:00', '2026-09-28T23:30:00+09:00'] },
  ];
  for (const { from, to, clock, savedDate, dates } of cases) inZone(from, () => {
    const f = fixture(t);
    f.register('travel', `매일 ${clock} 알람`);
    const original = f.service.views()[0];
    const readPreview = () => f.service.repeatPreviews([original], f.service.records()).get(original.id);
    assert.equal(original.localDateTime, savedDate);
    assert.equal(readPreview()?.timeZone, from);
    inZone(to, () => {
      const instants = dates.map(date => Date.parse(date));
      const revision = f.service.revision();
      assert.deepEqual(readPreview(), { timeZone: to, dates: instants });
      assert.equal(f.service.revision(), revision);
      for (const instant of instants) {
        const [pending] = pendingOf(f.service.records(), 'travel');
        assert.equal(pending.dueAt, instant);
        f.set(instant);
        f.service.tick();
        assert.equal(f.service.records().find(row => row.id === pending.id)?.status, 'due');
      }
    });
  });
});

test('crossing the date line retains the saved occurrence without forecasting an already-used ID', t => inZone('Pacific/Kiritimati', () => {
  const f = fixture(t);
  f.set(new Date(2026, 8, 25, 12).getTime());
  f.register('boundary', '매일 00:30 알람');
  f.set(pendingOf(f.service.records(), 'boundary')[0].dueAt);
  f.service.tick();
  const records = f.service.records();
  const [pending] = pendingOf(records, 'boundary');
  inZone('Pacific/Pago_Pago', () => {
    const revision = f.service.revision();
    const preview = f.service.repeatPreviews([pending], records).get(pending.id);
    assert.deepEqual(preview, { timeZone: 'Pacific/Pago_Pago', dates: [Date.parse('2026-09-25T23:30:00-11:00')] });
    assert.equal(f.service.revision(), revision);
  });
}));

test('a weekly repeat survives a skipped DST week during creation, ringing and restart recovery', t => inZone('America/New_York', () => {
  for (const [clock, older, first, restartDay, next, third] of [
    ['02:30', '2026-02-22', '2026-03-01', '2026-03-14', '2026-03-15', '2026-03-22'],
    ['01:30', '2026-10-18', '2026-10-25', '2026-11-07', '2026-11-08', '2026-11-15'],
  ]) {
    const at = (date: string, time: string) => new Date(`${date}T${time}:00`).getTime();
    const rule = { days: [0] as [0], hour: Number(clock.slice(0, 2)), minute: 30 };
    assert.equal(nextOccurrence(rule, at(first, clock))?.localDateTime, `${next} ${clock}`);
    assert.equal(latestOccurrenceAtOrBefore(rule, at(restartDay, '23:00'))?.localDateTime, `${first} ${clock}`);

    const f = fixture(t);
    f.set(at(first, '00:00')); f.register('weekly', '매주 일요일 06:00 알람');
    const original = f.service.views()[0];
    const preview = f.service.previewRepeatTime({ id: original.id, kind: original.kind, dueAt: original.dueAt, clock, scope: 'series' });
    assert.ok(preview.ok); assert.ok(f.service.changeRepeatTime(preview.plan).ok);
    assert.deepEqual(f.service.repeatPreviews(f.service.views(), f.service.records()).get(original.id)?.dates, [first, next, third].map(date => at(date, clock)));
    f.set(at(first, clock)); f.service.tick();
    assert.deepEqual(f.notified, [`${first} ${clock}`]);
    assert.deepEqual(pendingOf(f.service.records(), 'weekly').map(row => row.localDateTime), [`${next} ${clock}`]);

    // A new request made after the original weekly clock can still be registered.
    f.register('new', `매주 일요일 ${clock} 장비 확인 리마인더`);
    assert.deepEqual(pendingOf(f.service.records(), 'new').map(row => row.localDateTime), [`${next} ${clock}`]);

    const recovery = fixture(t);
    recovery.set(at(older, '00:00')); recovery.register('weekly', `매주 일요일 ${clock} 알람`);
    recovery.set(at(restartDay, '23:00')); recovery.restart(); recovery.restart();
    assert.deepEqual(recovery.service.views().map(row => [row.localDateTime, row.status, row.reason]), [
      [`${first} ${clock}`, 'due', 'recovered'], [`${next} ${clock}`, 'pending', null],
    ]);
    assert.deepEqual(recovery.skipped, [['weekly', 1]]);
    assert.deepEqual(recovery.notified, []);

    // An existing rule missing the next row because of the old search limit is repaired on restart.
    const repair = fixture(t);
    repair.set(at(first, '00:00')); repair.register('weekly', `매주 일요일 ${clock} 알람`);
    const pending = repair.service.views()[0];
    assert.ok(repair.store.due(pending.id, 'on-time', pending.dueAt));
    repair.set(at(first, clock)); repair.restart();
    assert.deepEqual(pendingOf(repair.service.records(), 'weekly').map(row => row.localDateTime), [`${next} ${clock}`]);
  }
}));

test('confirming a repeat stores one rule and exactly one pending occurrence; due occurrences line up the next one', t => inZone('Asia/Seoul', () => {
  const f = fixture(t);
  f.register('r1', '매주 월수금 07:00 운동 리마인더');
  assert.equal(f.service.recurrences().length, 1); assert.equal(f.service.recurrences()[0].label, '매주 월·수·금');
  let rows = f.service.views(); assert.equal(rows.length, 1);
  assert.equal(rows[0].localDateTime, '2026-09-28 07:00'); assert.equal(rows[0].id, 'r1-20260928'); assert.deepEqual(rows[0].recurrence, { id: 'r1', label: '매주 월·수·금' });
  // Monday 07:00 passes: the occurrence becomes due and Wednesday is created in the same tick.
  f.set(new Date(2026, 8, 28, 7, 0, 1).getTime()); f.service.tick();
  rows = f.service.views(); assert.deepEqual(rows.map(r => [r.id, r.status]), [['r1-20260928', 'due'], ['r1-20260930', 'pending']]);
  assert.equal(pendingOf(f.service.records(), 'r1').length, 1);
  // Acknowledging the due one does not create another; the pending one stays.
  f.service.acknowledge('r1-20260928'); assert.equal(pendingOf(f.service.records(), 'r1').length, 1);
  // Re-using the rule id or an occurrence id is refused like any processed request.
  assert.equal(f.service.preview('r1', '매일 9시 알람').ok, false); assert.equal(f.service.preview('r1-20260930', '내일 9시 알람').ok, false);
}));

test('repeat clock edits preserve weekday rules, history and the shared page across restart', t => inZone('Asia/Seoul', () => {
  const examples = [
    ['매일', '2026-09-26', '2026-09-27', '2026-09-28', '2026-09-29'],
    ['평일', '2026-09-28', '2026-09-29', '2026-09-30', '2026-10-01'],
    ['주말', '2026-09-26', '2026-09-27', '2026-10-03', '2026-10-04'],
    ['매주 월수금', '2026-09-28', '2026-09-30', '2026-10-02', '2026-10-05'],
  ] as const;
  for (const [label, first, second, third, fourth] of examples) {
    const f = fixture(t);
    f.register('edit', `${label} 17:00 책 반납 리마인더`);
    const pending = () => pendingOf(f.service.records(), 'edit')[0];
    const upcoming = () => f.service.repeatPreviews([pending()], f.service.records()).get(pending().id)?.dates;
    const at = (date: string, clock: string) => new Date(`${date}T${clock}:00+09:00`).getTime();
    assert.equal(pending().localDateTime, `${first} 17:00`);
    assert.deepEqual(upcoming(), [first, second, third].map(date => at(date, '17:00')));
    f.store.setPageUrl(pending(), 'https://example.com/');
    const request = { id: pending().id, kind: 'reminder', dueAt: pending().dueAt, clock: '16:30', scope: 'once' } as const;
    const once = f.service.previewRepeatTime(request);
    assert.ok(once.ok); assert.match(once.message, /17:00 → .*16:30.*\n.*그대로/);
    assert.equal(pending().dueAt, request.dueAt);
    assert.deepEqual(upcoming(), [first, second, third].map(date => at(date, '17:00')));
    assert.equal(f.service.changeRepeatTime(once.plan).ok, true);
    assert.deepEqual(upcoming(), [at(first, '16:30'), at(second, '17:00'), at(third, '17:00')]);
    assert.equal(f.service.changeRepeatTime(once.plan).ok, false);
    assert.equal(pending().id, request.id);
    f.restart();
    assert.equal(pending().localDateTime, `${first} 16:30`);
    assert.deepEqual(upcoming(), [at(first, '16:30'), at(second, '17:00'), at(third, '17:00')]);
    // Restart after the original time on the same day must recover the edited time.
    f.set(new Date(`${first}T18:00:00+09:00`).getTime()); f.restart();
    f.service.acknowledge(request.id);
    const history = f.service.records().find(row => row.id === request.id);
    assert.equal(history?.localDateTime, `${first} 16:30`); assert.equal(history?.reason, 'recovered');
    assert.equal(pending().localDateTime, `${second} 17:00`);
    const oldRule = f.service.recurrences()[0];
    const series = f.service.previewRepeatTime({ ...request, id: pending().id, dueAt: pending().dueAt, clock: '19:10', scope: 'series' });
    assert.ok(series.ok); assert.match(series.message, /이후 반복도.*17:00 → 19:10/);
    assert.equal(f.service.changeRepeatTime(series.plan).ok, true);
    assert.deepEqual(upcoming(), [second, third, fourth].map(date => at(date, '19:10')));
    f.restart();
    assert.equal(pending().localDateTime, `${second} 19:10`);
    assert.deepEqual(f.service.recurrences()[0], { ...oldRule, hour: 19, minute: 10 });
    assert.deepEqual(f.service.records().find(row => row.id === request.id), history);
    // Resume's first scheduler tick uses the edited instant and produces just one next occurrence.
    f.set(new Date(`${second}T19:11:00+09:00`).getTime()); f.service.tick(); f.service.tick();
    assert.deepEqual(f.notified, [`${second} 19:10`]);
    assert.equal(pendingOf(f.service.records(), 'edit').length, 1);
    assert.equal(pending().localDateTime, `${third} 19:10`);
    assert.equal(f.store.pageUrl(pending()), 'https://example.com/');
  }
}));

test('an earlier single edit produces no duplicate at the original clock, on ringing or skipping', t => inZone('Asia/Seoul', () => {
  for (const skip of [false, true]) {
    const f = fixture(t);
    f.register('e', '매일 17:00 알람');
    const first = f.service.views()[0];
    const preview = f.service.previewRepeatTime({ id: first.id, kind: 'alarm', dueAt: first.dueAt, clock: '11:00', scope: 'once' });
    assert.ok(preview.ok); assert.ok(f.service.changeRepeatTime(preview.plan).ok);
    if (skip) assert.ok(f.service.cancel(first.id).ok);
    else { f.set(new Date(2026, 8, 26, 11).getTime()); f.service.tick(); }
    assert.equal(pendingOf(f.service.records(), 'e')[0].localDateTime, '2026-09-27 17:00');
    f.set(new Date(2026, 8, 26, 18).getTime()); f.restart();
    assert.deepEqual(f.notified, skip ? [] : ['2026-09-26 11:00']);
    assert.equal(pendingOf(f.service.records(), 'e')[0].localDateTime, '2026-09-27 17:00');
  }
}));

test('repeat time changes roll back together, reject an outdated preview, and recover only the latest missed date', t => inZone('Asia/Seoul', () => {
  const f = fixture(t);
  f.register('rollback', '매일 17:00 알람');
  const row = f.service.views()[0];
  const request = { id: row.id, kind: 'alarm', dueAt: row.dueAt, clock: '12:00', scope: 'series' } as const;
  const preview = f.service.previewRepeatTime(request);
  assert.ok(preview.ok);
  const write = t.mock.method(f.store, 'changeRecurrenceTime', () => false);
  assert.throws(() => f.service.changeRepeatTime(preview.plan), /REPEAT_TIME_CHANGE_FAILED/);
  write.mock.restore();
  assert.deepEqual(f.service.views()[0], row);
  assert.equal(f.service.recurrences()[0].hour, 17);
  const once = f.service.previewRepeatTime({ ...request, scope: 'once' });
  assert.ok(once.ok); assert.ok(f.service.changeRepeatTime(once.plan).ok);
  assert.equal(f.service.changeRepeatTime(preview.plan).ok, false);
  f.set(new Date(2026, 8, 28, 18).getTime()); f.restart();
  assert.deepEqual(f.service.views().map(row => [row.localDateTime, row.status]),
    [['2026-09-28 17:00', 'due'], ['2026-09-29 17:00', 'pending']]);
  assert.deepEqual(f.skipped, [['rollback', 2]]);
  f.restart();
  assert.deepEqual(f.skipped, [['rollback', 2]]);
}));

test('repeat time preview refuses invalid, past, same and ambiguous clock times', t => inZone('America/New_York', () => {
  const f = fixture(t);
  f.set(new Date(2026, 9, 31, 12).getTime());
  f.register('dst', '매주 일요일 09:00 알람');
  const row = f.service.views()[0];
  const preview = (clock: string) => f.service.previewRepeatTime({ id: row.id, kind: 'alarm', dueAt: row.dueAt, scope: 'once', clock });
  assert.match(preview('25:00').message, /24시간/);
  assert.match(preview('09:00').message, /같은 시각/);
  assert.match(preview('01:30').message, /두 번/);
  f.set(new Date(2026, 10, 1, 8).getTime());
  assert.match(preview('07:00').message, /지나지 않은/);
  assert.equal(preview('08:15').ok, true);
  assert.deepEqual(f.service.views()[0], row);
}));

test('a pending exception can go back to the rule clock or become the regular time', t => inZone('Asia/Seoul', () => {
  const f = fixture(t);
  f.register('edit', '매일 17:00 알람');
  const preview = (clock: string, scope: 'once' | 'series') => {
    const row = f.service.views()[0];
    return f.service.previewRepeatTime({ id: row.id, kind: row.kind, dueAt: row.dueAt, scope, clock });
  };
  const first = preview('16:00', 'once');
  assert.ok(first.ok); assert.ok(f.service.changeRepeatTime(first.plan).ok);
  const restore = preview('17:00', 'series');
  assert.ok(restore.ok); assert.match(restore.message, /이후 반복은 매일 17:00 그대로/);
  assert.ok(f.service.changeRepeatTime(restore.plan).ok);
  assert.equal(f.service.views()[0].localDateTime, '2026-09-26 17:00');
  const second = preview('16:00', 'once');
  assert.ok(second.ok); assert.ok(f.service.changeRepeatTime(second.plan).ok);
  const promote = preview('16:00', 'series');
  assert.ok(promote.ok); assert.match(promote.message, /이후 반복도 매일 17:00 → 16:00/);
  assert.ok(f.service.changeRepeatTime(promote.plan).ok);
  assert.equal(f.service.recurrences()[0].hour, 16);
}));

test('skip cancels only this occurrence and lines up the next; stop ends the rule and cancels the pending occurrence', t => inZone('Asia/Seoul', () => {
  const f = fixture(t);
  f.register('d', '매일 오전 9시 약 알람');
  assert.equal(f.service.views()[0].id, 'd-20260927');
  const skip = f.service.cancel('d-20260927'); assert.equal(skip.ok, true); assert.match(skip.message, /이번 회차만/);
  assert.deepEqual(f.service.views().map(r => r.id), ['d-20260928']);
  assert.equal(f.service.records().find(r => r.id === 'd-20260927')!.status, 'cancelled');
  // Let the 09-28 occurrence ring first: stopping must also cancel that rung-but-unanswered occurrence (D-075 A).
  f.set(new Date(2026, 8, 28, 9, 0, 1).getTime()); f.service.tick();
  assert.deepEqual(f.service.views().map(r => [r.id, r.status]), [['d-20260928', 'due'], ['d-20260929', 'pending']]);
  const stop = f.service.stopRecurrence('d'); assert.equal(stop.ok, true);
  assert.deepEqual(stop.cancelledIds.sort(), ['d-20260928', 'd-20260929']);
  assert.deepEqual(f.service.views(), []); assert.equal(f.service.recurrences()[0].status, 'stopped');
  assert.equal(f.service.stopRecurrence('d').ok, false);
  f.advance(3 * 86_400_000); f.service.tick(); f.restart(); assert.deepEqual(f.service.views(), []);
  // History rows remain for the pet's memory.
  assert.equal(f.service.records().filter(r => r.recurrence?.id === 'd').length, 3);
}));

test('stop leaves an occurrence the caller marks completed untouched: only live occurrences are cancelled (2026-10-23 audit item 1)', t => inZone('Asia/Seoul', () => {
  const f = fixture(t);
  f.register('d', '매일 오전 9시 약 알람');
  // 09-27 09:00 rings and is acknowledged; the result record (FollowupService) later answers '했어요' for it.
  f.set(new Date(2026, 8, 27, 9, 0, 1).getTime()); f.service.tick(); f.service.acknowledge('d-20260927');
  assert.deepEqual(f.service.records().filter(r => r.recurrence?.id === 'd').map(r => [r.id, r.status]), [['d-20260927', 'acknowledged'], ['d-20260928', 'pending']]);
  const stop = f.service.stopRecurrence('d', ['d-20260927', 'other-rule-id']);
  assert.equal(stop.ok, true); assert.deepEqual(stop.cancelledIds, ['d-20260928']);
  assert.deepEqual(f.service.records().filter(r => r.recurrence?.id === 'd').map(r => [r.id, r.status]), [['d-20260927', 'acknowledged'], ['d-20260928', 'cancelled']]);
  assert.equal(f.service.recurrences()[0].status, 'stopped'); assert.deepEqual(f.service.views(), []);
  // Without the completed list, a rung-but-unanswered occurrence is still ended (D-075 A): the default is unchanged.
  f.register('e', '매일 오전 10시 물 리마인더');
  f.set(new Date(2026, 8, 27, 10, 0, 1).getTime()); f.service.tick(); f.service.acknowledge('e-20260927');
  assert.deepEqual(f.service.stopRecurrence('e').cancelledIds.sort(), ['e-20260927', 'e-20260928']);
  f.restart();
  assert.equal(f.service.records().find(r => r.id === 'd-20260927')!.status, 'acknowledged');
}));

test('a restart after several missed days announces only the latest missed occurrence and reports the skipped count', t => inZone('Asia/Seoul', () => {
  const f = fixture(t);
  f.register('m', '매일 오전 9시 약 알람'); // first occurrence Sunday 09-27 09:00
  // The app was off from Saturday through Wednesday 10:00: 09-27, 09-28, 09-29 missed, 09-30 is the latest missed.
  f.set(new Date(2026, 8, 30, 10).getTime()); f.restart();
  const rows = f.service.views();
  assert.deepEqual(rows.map(r => [r.id, r.status, r.reason, r.localDateTime]), [
    ['m-20260927', 'due', 'recovered', '2026-09-30 09:00'], ['m-20261001', 'pending', null, '2026-10-01 09:00']]);
  assert.deepEqual(f.skipped, [['m', 3]]);
  // A second restart with nothing new does not report again or add rows.
  f.restart(); assert.deepEqual(f.skipped, [['m', 3]]); assert.equal(f.service.views().length, 2);
}));

test('a v1 schedule store is migrated to v3 with a pre-upgrade copy, keeping one-time rows unchanged', t => inZone('Asia/Seoul', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-recurrence-v1-')); t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = scheduleDatabasePath(directory); require('node:fs').mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE schedules (id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('alarm','reminder')), content TEXT NOT NULL, due_at INTEGER NOT NULL,
    local_date_time TEXT NOT NULL, time_zone TEXT NOT NULL, utc_offset_minutes INTEGER NOT NULL, created_at INTEGER NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('pending','due','cancelled','acknowledged')), reason TEXT CHECK(reason IN ('on-time','late','recovered')),
    system_delivery TEXT NOT NULL CHECK(system_delivery IN ('not-requested','requested','shown','failed','unsupported','unknown')),
    app_displayed INTEGER NOT NULL CHECK(app_displayed IN (0,1))) STRICT; PRAGMA application_id=${0x4a505333}; PRAGMA user_version=1;`);
  const due = new Date(2026, 8, 27, 10).getTime();
  db.prepare("INSERT INTO schedules VALUES ('old', 'reminder', '서류 확인', ?, '2026-09-27 10:00', 'Asia/Seoul', 540, ?, 'pending', NULL, 'not-requested', 0)").run(due, due - 3600000);
  db.close();
  const store = new ScheduleRepository(directory); t.after(() => store.close());
  assert.deepEqual(store.all().map(r => [r.id, r.status, r.recurrence]), [['old', 'pending', null]]);
  assert.deepEqual(store.recurrences(), []);
  const check = new DatabaseSync(file, { readOnly: true }); assert.equal(check.prepare('PRAGMA user_version').get()!.user_version, 3); check.close();
  assert.equal(readdirSync(path.dirname(file)).filter(name => name.startsWith('schedules.sqlite3.v1-backup-')).length, 1);
}));

test('monthly input stays in the child stage and requires a new choice for every 29th–31st', t => inZone('Asia/Seoul', () => {
  const f = fixture(t);
  const input = '매달 25일 오후 6시 관리비 알려줘';
  assert.equal(parseSchedule('baby', input, saturday9()).ok, false);
  const ordinary = f.service.preview('ordinary', input);
  assert.ok(ordinary.ok);
  assert.equal(ordinary.draft.localDateTime, '2026-10-25 18:00');
  assert.equal(ordinary.draft.content, '관리비');
  assert.deepEqual(ordinary.draft.recurrence, { dayOfMonth: 25, shortMonth: null, hour: 18, minute: 0, label: '매달 25일' });
  assert.equal(f.service.confirm('ordinary').ok, true);
  for (const day of [29, 30, 31]) {
    const id = `monthly-${day}`;
    const sentence = `매월 ${day}일 저녁 여섯 시에 화분 정리 알려 주세요!`;
    const waiting = f.service.preview(id, sentence);
    assert.ok(!waiting.ok);
    assert.equal(waiting.shortMonthDay, day);
    assert.equal(f.service.confirm(id).ok, false);
    assert.equal(f.service.chooseShortMonth(id, 'invalid').ok, false);
    assert.equal(f.service.chooseShortMonth('different', 'skip').ok, false);
    const selected = f.service.chooseShortMonth(id, 'last-day');
    assert.ok(selected.ok);
    assert.equal(selected.draft.content, '화분 정리');
    assert.match(selected.draft.recurrence!.label, /말일/);
    assert.equal(f.service.recurrences().length, day - 28);
    assert.equal(f.service.confirm(id).ok, true);
    assert.equal(f.service.confirm(id).ok, true, 'confirm retry is idempotent');
    assert.equal(f.service.chooseShortMonth(id, 'skip').ok, false);
  }
  const unclear = f.service.preview('unsure', '재료 확인 매달 31일 7시 리마인더');
  assert.ok(!unclear.ok && unclear.clarification);
  const afternoon = f.service.preview('unsure', unclear.clarification.choices[1].input);
  assert.ok(!afternoon.ok && afternoon.shortMonthDay === 31);
  f.service.discard();
  assert.equal(f.service.chooseShortMonth('unsure', 'skip').ok, false);
  for (const malformed of [
    '매달 오후 6시 알람', '매월 0일 오후 6시 알람', '매달 32일 오후 6시 알람',
    '매달 29일 약 알려줘', '매달 30일 내일 오후 6시 알람', '매월 31일 매일 9시 알람',
    '매달 30일 31일 오후 6시 알람', '매달 25일 오후 6시 7 시 알람', '매달 31일 10분 뒤 알람',
  ]) {
    const reply = f.service.preview('invalid', malformed);
    assert.ok(!reply.ok && !reply.shortMonthDay && !reply.unrecognized, malformed);
  }
}));

test('monthly dates follow the calendar through leap February, short months and the new year', () => inZone('Asia/Seoul', () => {
  for (const [year, day, shortMonth, expected] of [
    [2026, 29, 'skip', '03-29'], [2028, 29, 'skip', '02-29'],
    [2026, 30, 'last-day', '02-28'], [2028, 31, 'last-day', '02-29'],
    [2026, 30, 'skip', '03-30'], [2028, 31, 'skip', '03-31'],
  ] as const) {
    const rule = { dayOfMonth: day, shortMonth, hour: 18, minute: 0 };
    const next = nextOccurrence(rule, new Date(year, 1, 1).getTime())!;
    assert.equal(next.localDateTime, `${year}-${expected} 18:00`);
    assert.deepEqual(latestOccurrenceAtOrBefore(rule, next.dueAt), next);
  }
  const rule = { dayOfMonth: 31, shortMonth: 'last-day' as const, hour: 18, minute: 0 };
  const december = nextOccurrence(rule, new Date(2026, 11, 30).getTime())!;
  assert.equal(nextOccurrence(rule, december.dueAt)?.localDateTime, '2027-01-31 18:00');
}));

test('monthly DST gaps and folds skip that occurrence and a used month stays used across timezones', () => {
  inZone('America/New_York', () => {
    assert.equal(nextOccurrence({ dayOfMonth: 8, shortMonth: null, hour: 2, minute: 30 },
      new Date(2026, 2, 1).getTime())?.localDateTime, '2026-04-08 02:30');
    assert.equal(nextOccurrence({ dayOfMonth: 1, shortMonth: null, hour: 1, minute: 30 },
      new Date(2026, 10, 1).getTime())?.localDateTime, '2026-12-01 01:30');
  });
  const rule = { dayOfMonth: 1, shortMonth: null, hour: 0, minute: 0 };
  const january = inZone('Pacific/Kiritimati', () => nextOccurrence(rule, Date.UTC(2026, 11, 31, 8))!);
  inZone('Pacific/Pago_Pago', () => {
    assert.equal(nextAfterOccurrence(rule, january, january.dueAt)?.localDateTime, '2027-02-01 00:00');
  });
});

test('monthly preview, single and series edits, skip, missed recovery and stop share the saved policy', t => inZone('Asia/Seoul', () => {
  const f = fixture(t);
  const at = (stamp: string) => new Date(stamp.replace(' ', 'T') + ':00+09:00').getTime();
  const pending = () => pendingOf(f.service.records(), 'month')[0];
  const preview = () => {
    const row = pending();
    return f.service.repeatPreviews([row], f.service.records()).get(row.id)!.dates;
  };
  const edit = (clock: string, scope: 'once' | 'series') => {
    const { id, kind, dueAt } = pending();
    const plan = f.service.previewRepeatTime({ id, kind, dueAt, clock, scope });
    assert.ok(plan.ok);
    assert.ok(f.service.changeRepeatTime(plan.plan).ok);
  };
  const now = at('2026-12-29 10:00');
  f.set(now);
  f.register('week', '매주 수요일 09:00 실내 운동 알림');
  assert.equal(f.service.preview('month', '매달 31일 오후 6시 소모품 확인 알려줘').ok, false);
  assert.ok(f.service.chooseShortMonth('month', 'last-day').ok);
  assert.ok(f.service.confirm('month').ok);
  assert.equal(f.service.records().length, 2, 'only one pending row per repeat');
  const expected = ['2026-12-31 18:00', '2027-01-31 18:00', '2027-02-28 18:00'];
  assert.deepEqual(preview(), expected.map(at));
  edit('17:00', 'once');
  expected[0] = '2026-12-31 17:00';
  assert.deepEqual(preview(), expected.map(at));
  f.restart();
  assert.deepEqual(preview(), expected.map(at));
  f.set(at('2026-12-31 17:01'));
  f.service.tick();
  f.service.tick();
  assert.deepEqual(f.notified, ['2026-12-30 09:00', '2026-12-31 17:00']);
  edit('19:10', 'series');
  assert.deepEqual(preview(), ['2027-01-31 19:10', '2027-02-28 19:10', '2027-03-31 19:10'].map(at));
  assert.ok(f.service.cancel(pending().id).ok);
  assert.equal(pending().localDateTime, '2027-02-28 19:10');
  f.set(at('2027-04-30 20:00'));
  f.restart();
  assert.deepEqual(f.skipped.filter(([id]) => id === 'month'), [['month', 2]]);
  assert.equal(pending().localDateTime, '2027-05-31 19:10');
  assert.ok(f.service.records().some(row => row.recurrence?.id === 'month' && row.localDateTime === '2027-04-30 19:10' && row.reason === 'recovered'));
  assert.ok(f.service.stopRecurrence('month').ok);
  f.restart();
  assert.equal(pending(), undefined);
  assert.equal(f.service.confirm('month').ok, false);
  assert.ok(f.service.recurrences().some(rule => rule.id === 'week' && rule.status === 'active'));
}));

test('a v2 weekly rule and its next occurrence survive conversion and reopen', t => inZone('Asia/Seoul', () => {
  const f = fixture(t);
  f.register('weekly', '매주 월수금 18:30 장비 확인');
  const expectedRules = f.service.recurrences();
  const expectedRows = f.service.records();
  const file = scheduleDatabasePath(f.directory);
  f.restart(() => {
    const db = new DatabaseSync(file);
    try {
      db.exec('ALTER TABLE recurrences DROP COLUMN short_month; ALTER TABLE recurrences DROP COLUMN day_of_month; PRAGMA user_version=2;');
    } finally { db.close(); }
  });
  assert.deepEqual(f.service.recurrences(), expectedRules);
  assert.deepEqual(f.service.records(), expectedRows);
  const copies = readdirSync(path.dirname(file)).filter(name => name.startsWith('schedules.sqlite3.v2-backup-'));
  assert.equal(copies.length, 1);
  const preserved = new DatabaseSync(path.join(path.dirname(file), copies[0]), { readOnly: true });
  try {
    assert.equal(preserved.prepare('PRAGMA user_version').get()!.user_version, 2);
    assert.equal(preserved.prepare('SELECT days FROM recurrences').get()!.days, '135');
  } finally { preserved.close(); }
}));

test('weekly titles keep bare 매월 or 매달 and real competing rules are refused', () => inZone('Asia/Seoul', () => {
  for (const child of [false, true]) {
    for (const title of ['매월 결산 자료 읽기', '매달 뉴스레터 확인']) {
      const reply = parseSchedule('weekly', `매주 금요일 오후 6시 ${title} 알려줘`, saturday9(), { child });
      assert.ok(reply.ok);
      assert.equal(reply.draft.content, title);
      assert.deepEqual(reply.draft.recurrence, { days: [5], hour: 18, minute: 0, label: '매주 금' });
    }
  }
  const mixed = parseSchedule('mixed', '매주 금요일 매월 25일 오후 6시 보고서 확인 알려줘', saturday9(), { child: true });
  assert.ok(!mixed.ok);
  assert.match(mixed.message, /반복 규칙은 하나/);
}));

test('explicit monthly exceptions are answered before an AM/PM question or confirmation', () => inZone('Asia/Seoul', () => {
  for (const text of [
    '매월 25일 2월은 빼고 오후 6시 점검 알려줘',
    '매달 31일 6시 점검 알려줘 2월에는 제외',
    '12월까지만 매달 25일 오후 6시 점검 알려줘',
    '매달 25일부터 오후 6시 점검 알려줘',
    '매달 25일 공휴일은 건너뛰고 오후 6시 점검 알려줘',
    '매달 25일 짝수 달에만 오후 6시 점검 알려줘',
    '매달 25일 오후 6시 평일이면 화분 점검 알려줘',
    '매달 31일 저녁 여섯 시 공휴일일 때만 점검 알려줘',
  ]) {
    const reply = parseSchedule('monthly', text, saturday9(), { child: true });
    assert.ok(!reply.ok);
    assert.match(reply.message, /조건은 아직 등록할 수 없어요/);
    assert.equal(reply.clarification, undefined);
    assert.equal(reply.shortMonthDay, undefined);
    assert.equal(reply.unrecognized, undefined);
  }
  const edit = parseEditRequest('매월 25일 오후 6시 점검 알림 2월은 빼 줘');
  assert.ok(edit && !edit.ok);
  assert.match(edit.message, /조건은 아직 등록할 수 없어요/);
}));

test('alternating repeats are never reduced to a single occurrence', () => inZone('Asia/Seoul', () => {
  for (const text of ['격주 금요일 오후 3시 책 반납 알려줘', '격월 25일 오후 6시 점검 알려줘']) {
    const reply = parseSchedule('alternating', text, saturday9(), { child: true });
    assert.ok(!reply.ok);
    assert.match(reply.message, /격주·격월 간격/);
    assert.equal(reply.unrecognized, undefined);
  }
}));

test('an expired monthly registration shows the new first date and saves only after reconfirming', t => inZone('Asia/Seoul', () => {
  const f = fixture(t);
  f.set(new Date(2027, 0, 31, 17, 59).getTime());
  const question = f.service.preview('monthly', '매달 31일 오후 6시 점검 알려줘');
  assert.ok(!question.ok && question.shortMonthDay === 31);
  const preview = f.service.chooseShortMonth('monthly', 'last-day');
  assert.ok(preview.ok);
  assert.equal(preview.draft.localDateTime, '2027-01-31 18:00');
  f.advance(60_000);
  const february = f.service.confirm('monthly');
  assert.equal(february.ok, false);
  assert.match(february.message, /2027-02-28 18:00/);
  assert.equal(february.renewedDraft?.localDateTime, '2027-02-28 18:00');
  assert.deepEqual(february.renewedDraft?.recurrence, preview.draft.recurrence);
  assert.deepEqual(f.service.recurrences(), []);
  assert.deepEqual(f.service.records(), []);
  f.set(new Date(2027, 1, 28, 18).getTime());
  const march = f.service.confirm('monthly');
  assert.equal(march.ok, false);
  assert.equal(march.renewedDraft?.localDateTime, '2027-03-31 18:00');
  assert.deepEqual(f.service.records(), []);
  assert.equal(f.service.confirm('monthly').ok, true);
  assert.equal(f.service.records()[0].localDateTime, '2027-03-31 18:00');
  assert.equal(f.service.confirm('monthly').ok, true);
  assert.equal(f.service.records().length, 1);
}));
