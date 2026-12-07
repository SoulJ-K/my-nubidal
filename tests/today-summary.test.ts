import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isTodayQuestion, parseDayQuestion, buildTodaySummary, localDay, timeUntil, todayQuestionHint, TODAY_QUESTION_HINT } from '../src/assistant/today-summary';
import { TimerService } from '../src/assistant/timer';
import { TimerRepository } from '../src/storage/timer-repository';
import { ReminderService } from '../src/assistant/reminders';
import { ScheduleRepository } from '../src/storage/schedule-repository';
import { FollowupService } from '../src/assistant/followup';
import { FollowupRepository } from '../src/storage/followup-repository';
import { PanelController } from '../src/assistant/panel-controller';
import type { PanelItem } from '../src/shared/assistant-panel';
import type { FollowupRecord } from '../src/shared/followup';
import type { TaskRecord } from '../src/shared/task';

test('weekly footer uses the displayed local dates at midnight and year boundaries, with all tied days in date order', () => {
  const date = (day: number, hour = 0, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();
  const now = date(30, 12);
  const range = parseDayQuestion('이번 주에는 뭐 해야 돼？', now)!;
  const task = (id: string, dateString: string, status: TaskRecord['status'] = 'pending'): TaskRecord => ({
    id, text: id, date: dateString, status, createdAt: now, updatedAt: now, completedAt: status === 'done' ? now : null,
  });
  const rows = [item('sunday', 'alarm', date(34, 23, 59)), item('monday-boundary', 'reminder', date(35)),
    item('friday-midnight', 'alarm', date(32)), item('friday-later', 'reminder', date(32, 12)),
    item('time-passed', 'alarm', date(29, 23, 59), 'due'), item('timer', 'timer', date(30, 13)),
    item('waiting', 'reminder', date(32, 1))];
  const results = [followup('recently-done', 'alarm', 'done', { dueAt: date(29), completedAt: date(30, 10) }),
    followup('finished-timer', 'timer', 'done', { completedAt: date(30, 11) }),
    followup('waiting', 'reminder', 'active', { dueAt: date(30, 9), nextReminderAt: date(32, 1) })];
  const tasks = [task('sunday-task', '2027-01-03'), task('next-week-task', '2027-01-04'),
    task('old-task', '2026-12-29', 'done'), task('cancelled-task', '2027-01-01', 'cancelled')];
  const summary = buildTodaySummary(rows, results, now, range, tasks, [], false, true);
  assert.deepEqual(summary.upcoming.map(row => row.title), ['friday-midnight', 'friday-later', 'sunday']);
  assert.deepEqual(summary.attention.map(row => row.title), ['time-passed', 'waiting']);
  assert.deepEqual(summary.done.map(row => row.title), ['recently-done', 'finished-timer', 'old-task']);
  assert.deepEqual(summary.tasks?.map(row => row.title), ['sunday-task']);
  assert.equal(summary.weeklyLine, '일정 8건 · 기간 내 공동 최다 수·금·일 각 2건');
  const outsideOnly = buildTodaySummary([rows[4]], [], now, range, [], [], false, true);
  assert.equal(outsideOnly.weeklyLine, '일정 1건 · 조회 기간 내 0건');
  const next = buildTodaySummary(rows, results, now, parseDayQuestion('다음주 스케줄 보여줘!', now)!, tasks, [], false, true);
  assert.deepEqual(next.upcoming.map(row => row.title), ['monday-boundary']);
  assert.deepEqual(next.tasks?.map(row => row.title), ['next-week-task']);
  assert.equal(next.weeklyLine, undefined);
});

test('today questions match whole sentences only; schedule requests keep their route', () => {
  for (const text of ['오늘 뭐 있어?', '오늘 뭐있어', '오늘 뭐 있어요?', '오늘 일정', '오늘 일정 알려줘', '오늘 일정은 뭐야?',
    '오늘 할 일', '오늘 할일', '오늘 할 일 알려주세요', '오늘 할 일 뭐 있어?', ' 오늘   일정 보여줘! ', '오늘 일정 있어?',
    '오늘은 뭐 있어?', '오늘의 일정', '오늘 뭐 해야 해?', '오늘 뭐 해야 돼?', '오늘 뭐 남았어?', '오늘 스케줄', '오늘 계획',
    '오늘 할 거 뭐 있어?', '오늘 남은 일정', '오늘은 일정 있어?', '오늘 스케줄 알려줘', '오늘 남은 할 일 뭐야?', '오늘 일정 뭐 남았어?',
    '오늘 일정 좀 알려줘', '오늘 남은 거 뭐야?', '오늘 스케쥴', '오늘 일정 어때?', '오늘 일정 확인', '오늘 할 일 목록', '오늘 일정 확인해줘',
    '오늘알람', '오늘 알람', '오늘 알림 뭐 있어?', '오늘 리마인더 목록', '오늘 알람들', '오늘 남은 알람'])
    assert.equal(isTodayQuestion(text), true, text);
  for (const text of ['오늘 7시 알람', '오늘 오후 3시 할 일 리마인더', '오늘 할 일 리마인더해줘', '내일 뭐 있어?', '내일 일정',
    '오늘', '뭐 있어?', '오늘 뭐해?', '라면 3분 타이머', '', 3, null, '오늘 일정'.repeat(30),
    '오늘은 7시 알람', '오늘 계획 알람해줘', '오늘 스케줄 15:00 회의 리마인더', '오늘 뭐 해', '오늘 남은 시간', '오늘의 할 일 리마인더', '내일 스케줄', '오늘은 뭐해?',
    '오늘 할 일 알람해줘', '오늘 일정 3시 리마인더', '오늘은 쉬고 싶어', '오늘 뭐 먹지?', '오늘 뭐 해야 돼 알람', '오늘 계획 7시에 알려줘', '오늘 확인', '오늘 좀 알려줘'])
    assert.equal(isTodayQuestion(text), false, String(text));
});

test('schedule questions without a readable 오늘 form get a usage hint; registrations and other talk do not', () => {
  // 2026-10-26 A3: '내일 일정 알려줘'·'이번 주 계획' are now read (parseDayQuestion), so they left this list.
  for (const text of ['일정 알려줘', '할 일 뭐 있어?', '남은 일정', '스케줄', '오늘 일정 어떻게 돼?', '지금 할 일 뭐야', '다음 달 일정 알려줘'])
    assert.equal(todayQuestionHint(text), TODAY_QUESTION_HINT, text);
  for (const text of ['오늘 뭐 있어?', '오늘 할 일 리마인더해줘', '내일 회의 일정 잡아줘', '할 일 3시 알람', '내일 오후 일정', '라면 3분 타이머',
    '뭐 있어?', '뭐해?', '간식먹어', '일정 7:30 리마인더', '안녕', '내일 일곱시 일정', '일정 등록', 3, null, '일정'.repeat(60),
    '계획대로 잘 됐어', '주말 계획 세웠어', '할 일이 너무 많아', '일정이 바빠', '할 거 없어 심심해', '오늘 할 일 다 했어'])
    assert.equal(todayQuestionHint(text), null, String(text));
});

const at = (hour: number, minute = 0, day = 20) => new Date(2026, 9, day, hour, minute).getTime();
const item = (id: string, kind: PanelItem['kind'], dueAt: number, status: PanelItem['status'] = 'pending', extra: Partial<PanelItem> = {}): PanelItem =>
  ({ id, kind, title: id, dueAt, status, remainingMs: Math.max(0, dueAt - at(9)), delivery: 'not-requested', acknowledged: false, ...extra });
const followup = (id: string, kind: FollowupRecord['kind'], status: FollowupRecord['status'], extra: Partial<FollowupRecord> = {}): FollowupRecord =>
  ({ id, kind, title: id, dueAt: 0, firstProcessedAt: 0, acknowledgedAt: null, status, round: 0, rounds: [], nextReminderAt: null,
    cardAt: null, notYetCount: 0, completedAt: null, undo: null, ...extra });

test('summary groups attention, today upcoming, all timers and today done; excludes tomorrow, cancelled and yesterday', () => {
  const now = at(9);
  const summary = buildTodaySummary([
    item('tomorrow-reminder', 'reminder', at(8, 0, 21)),
    item('lunch-alarm', 'alarm', at(12, 30)),
    item('morning-alarm', 'alarm', at(10)),
    item('night-timer', 'timer', at(1, 0, 21), 'pending', { remainingMs: 16 * 3600000 }),
    item('paused-timer', 'timer', at(8), 'paused', { remainingMs: 90000 }),
    item('tea-timer', 'timer', at(9, 5), 'pending', { remainingMs: 300000 }),
    item('missed-reminder', 'reminder', at(8), 'due'),
    item('old-alarm', 'alarm', at(22, 0, 19), 'due', { acknowledged: true }),
    item('later-reminder', 'reminder', at(9, 30), 'pending'),
  ], [
    followup('later-reminder', 'reminder', 'active', { dueAt: at(7, 45), nextReminderAt: at(9, 30), notYetCount: 1 }),
    followup('done-late', 'alarm', 'done', { completedAt: at(8, 50) }),
    followup('done-early', 'timer', 'done', { completedAt: at(0, 1) }),
    followup('done-yesterday', 'alarm', 'done', { completedAt: at(23, 59, 19) }),
    followup('cancelled', 'reminder', 'cancelled', { completedAt: null }),
  ], now);
  assert.equal(summary.dateLabel, '10월 20일 (화)');
  assert.deepEqual(summary.attention.map(row => [row.title, row.time, row.note]), [
    ['old-alarm', '10/19 22:00', '알람 · 알림 확인 · 결과 대기'],
    ['later-reminder', '07:45', '리마인더 · 다시 알림 09:30'],
    ['missed-reminder', '08:00', '리마인더 · 시간 지남 · 미확인'],
  ]);
  assert.deepEqual(summary.upcoming.map(row => [row.title, row.time]), [['morning-alarm', '10:00'], ['lunch-alarm', '12:30']]);
  assert.deepEqual(summary.timers.map(row => [row.title, row.time, row.note, row.remaining]), [
    ['tea-timer', '09:05', '타이머 · 진행 중', '05:00'],
    ['night-timer', '10/21 01:00', '타이머 · 진행 중', '16:00:00'],
    ['paused-timer', '정지', '타이머 · 일시정지', '01:30'],
  ]);
  assert.deepEqual(summary.next, { key: 'reminder:later-reminder', label: '09:30 later-reminder 다시 알림', left: '30분 뒤' },
    'a sooner re-reminder comes before the 10:00 alarm');
  assert.deepEqual(summary.done.map(row => [row.title, row.time, row.note]), [['done-early', '00:01', '타이머 · 했어요'], ['done-late', '08:50', '알람 · 했어요']]);
  assert.equal(summary.empty, false);
});

test('empty day stays empty even with finished results; day bounds follow local midnight', () => {
  const now = at(23, 59);
  const empty = buildTodaySummary([item('next-day', 'alarm', at(0, 0, 21))], [], now);
  assert.equal(empty.empty, true);
  assert.deepEqual([empty.attention, empty.upcoming, empty.timers, empty.done], [[], [], [], []]);
  const finished = buildTodaySummary([], [followup('x', 'alarm', 'done', { completedAt: at(7) })], now);
  assert.equal(finished.empty, true); assert.equal(finished.done.length, 1);
  assert.deepEqual(localDay(now), { start: at(0), end: at(0, 0, 21) });
  assert.equal(empty.next, null, 'no upcoming today hides the next line');
});

test('next line counts down from the first upcoming item', () => {
  const rows = [item('meeting', 'alarm', at(15)), item('late', 'reminder', at(20))];
  assert.deepEqual(buildTodaySummary(rows, [], at(14, 15)).next, { key: 'alarm:meeting', label: '15:00 meeting', left: '45분 뒤' });
  assert.equal(buildTodaySummary(rows, [], at(13, 40)).next?.left, '1시간 20분 뒤');
  assert.equal(buildTodaySummary(rows, [], at(14, 59) + 30000).next?.left, '곧');
  assert.equal(buildTodaySummary([item('late', 'reminder', at(20))], [], at(9)).next?.label, '20:00 late');
  const waitingRow = item('stretch', 'timer', at(9, 30));
  const waitingFollowup = followup('stretch', 'timer', 'active', { dueAt: at(9), nextReminderAt: at(9, 30), notYetCount: 1 });
  assert.deepEqual(buildTodaySummary([...rows, waitingRow], [waitingFollowup], at(9, 10)).next,
    { key: 'timer:stretch', label: '09:30 stretch 다시 알림', left: '20분 뒤' });
  assert.equal(buildTodaySummary([...rows, waitingRow], [waitingFollowup], at(9, 40)).next?.label, '15:00 meeting', 'a passed re-reminder time is not next');
  const tomorrowRow = item('stretch', 'timer', at(8, 0, 21));
  assert.equal(buildTodaySummary([tomorrowRow], [{ ...waitingFollowup, nextReminderAt: at(8, 0, 21) }], at(22)).next, null, 'a re-reminder tomorrow is not today');
  for (const [ms, text] of [[0, '곧'], [59999, '곧'], [60000, '1분 뒤'], [60001, '2분 뒤'], [3600000, '1시간 뒤'], [3660000, '1시간 1분 뒤'], [7200000, '2시간 뒤']] as const)
    assert.equal(timeUntil(ms), text, String(ms));
});

test('controller summary follows real timer, schedule and follow-up services', async t => {
  const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-today-'));
  let now = at(9);
  const timers = new TimerService(new TimerRepository(directory), { wall: () => now, monotonic: () => now }, report => report('failed'), () => {});
  const schedules = new ReminderService(new ScheduleRepository(directory), () => now, (_row, report) => report('failed'), () => {});
  const followups = new FollowupService(new FollowupRepository(directory), () => now);
  const panel = new PanelController(timers, schedules, followups, () => 'baby', () => {}, async () => ({ ok: false, message: 'test' }), () => now);
  t.after(() => { timers.dispose(); schedules.dispose(); followups.dispose(); rmSync(directory, { recursive: true, force: true }); });
  assert.equal(panel.today().empty, true);
  for (const [id, input] of [['paper', '오늘 10:00 리마인더 서류 확인'], ['call', '오늘 15:00 전화 알람'], ['next', '내일 09:00 약 알람']] as const) {
    assert.equal(schedules.preview(id, input).ok, true); assert.equal(schedules.confirm(id).ok, true);
  }
  assert.equal(panel.submitTimer('tea', '차 1분 타이머', 'default').ok, true);
  assert.equal(panel.submitTimer('stretch', '스트레칭 2분 타이머', 'default').ok, true);
  let summary = panel.today();
  assert.deepEqual(summary.upcoming.map(row => row.title), ['서류 확인', '전화']);
  assert.deepEqual(summary.timers.map(row => row.title), ['차', '스트레칭']);
  now += 120000; timers.tick(); panel.sync();
  summary = panel.today();
  assert.deepEqual(summary.attention.map(row => row.title), ['차', '스트레칭']);
  assert.equal((await panel.action({ type: 'done', kind: 'timer', id: 'tea', round: 0 })).ok, true);
  assert.equal((await panel.action({ type: 'later', kind: 'timer', id: 'stretch', round: 0, delayMs: 300000 })).ok, true);
  assert.equal((await panel.action({ type: 'cancel', kind: 'reminder', id: 'paper' })).ok, true);
  summary = panel.today();
  assert.deepEqual(summary.done.map(row => [row.title, row.note]), [['차', '타이머 · 했어요']]);
  assert.deepEqual(summary.attention.map(row => [row.title, row.time, row.note]), [['스트레칭', '09:02', '타이머 · 다시 알림 09:07']]);
  assert.deepEqual(summary.upcoming.map(row => row.title), ['전화'], 'cancelled reminder and tomorrow alarm stay out');
  assert.equal([...summary.attention, ...summary.upcoming, ...summary.timers, ...summary.done].some(row => row.title === '서류 확인'), false);
  now = at(0, 1, 21); timers.tick(); schedules.tick(); followups.tick();
  summary = panel.today();
  assert.equal(summary.done.length, 0, 'yesterday\'s done results leave the new day');
  assert.deepEqual(summary.upcoming.map(row => row.title), ['약']);
});

test('an open card reads the stores once per refresh, not twice', t => {
  const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-today-reads-'));
  const now = at(9);
  const timers = new TimerService(new TimerRepository(directory), { wall: () => now, monotonic: () => now }, report => report('failed'), () => {});
  const schedules = new ReminderService(new ScheduleRepository(directory), () => now, (_row, report) => report('failed'), () => {}, { child: () => true });
  const followups = new FollowupService(new FollowupRepository(directory), () => now);
  const panel = new PanelController(timers, schedules, followups, () => 'baby', () => {}, async () => ({ ok: false, message: 'test' }), () => now);
  t.after(() => { timers.dispose(); schedules.dispose(); followups.dispose(); rmSync(directory, { recursive: true, force: true }); });
  assert.equal(panel.submitTimer('tea', '차 5분 타이머', 'default').ok, true);
  assert.equal(schedules.preview('call', '오늘 10:00 전화 알람').ok, true);
  assert.equal(schedules.confirm('call').ok, true);
  let reads = 0;
  for (const target of [timers, schedules, followups] as unknown as Record<string, (...args: unknown[]) => unknown>[])
    for (const name of ['records', 'views']) if (typeof target[name] === 'function') {
      const original = target[name].bind(target); target[name] = (...args: unknown[]) => { reads++; return original(...args); };
    }
  const count = (work: () => void) => { reads = 0; work(); return reads; };
  const separate = count(() => { panel.state(); panel.today(); });
  const single = count(() => panel.todaySnapshot());
  const listOnly = count(() => panel.state());
  t.diagnostic(`store reads per refresh: list only ${listOnly}, list + card before ${separate}, snapshot ${single}`);
  assert.equal(single, listOnly + 1, 'the snapshot adds one follow-up read to the plain list read');
  assert.equal(count(() => assert.equal(panel.todayFor('이번 주 일정')?.today.weeklyLine, '일정 1건 · 최다 화요일 (1건)')), single);
  assert.ok(single < separate);
  const snapshot = panel.todaySnapshot();
  const occurrence = snapshot.state.items.find(row => row.id === 'call')?.occurrenceKey;
  assert.ok(occurrence);
  assert.equal(snapshot.today.upcoming[0].occurrenceKey, occurrence);
  assert.equal(snapshot.today.timers[0].occurrenceKey, undefined);
  assert.deepEqual(snapshot.today, panel.today());
});

test('weekday repeats meet the today card: today\'s occurrence, skip, re-reminder and stop (integration of D-075 and D-076)', async t => {
  const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-today-repeat-'));
  let now = at(8);
  const timers = new TimerService(new TimerRepository(directory), { wall: () => now, monotonic: () => now }, report => report('failed'), () => {});
  let child = true;
  const schedules = new ReminderService(new ScheduleRepository(directory), () => now, (_row, report) => report('failed'), () => {}, { child: () => child });
  const followups = new FollowupService(new FollowupRepository(directory), () => now);
  const panel = new PanelController(timers, schedules, followups, () => 'baby', () => {}, async () => ({ ok: false, message: 'test' }), () => now);
  t.after(() => { timers.dispose(); schedules.dispose(); followups.dispose(); rmSync(directory, { recursive: true, force: true }); });
  for (const [id, input] of [['pill', '매일 오전 9시 약 알람'], ['walk', '매일 10:00 산책 리마인더']] as const) {
    assert.equal(schedules.preview(id, input).ok, true, input); assert.equal(schedules.confirm(id).ok, true, input);
  }
  let today = panel.today();
  const week = () => panel.todayFor('이번 주 스케줄 알려줘')!.today;
  assert.equal(today.weeklyLine, undefined);
  assert.equal(week().weeklyLine, '일정 2건 · 최다 화요일 (2건)');
  assert.deepEqual(today.upcoming.map(row => [row.time, row.title]), [['09:00', '약'], ['10:00', '산책']], 'today\'s occurrences are today\'s plan');
  assert.deepEqual(today.next, { key: today.upcoming[0].key, label: '09:00 약', left: '1시간 뒤' });
  // Skipping this time moves the walk to tomorrow, so it leaves today's card.
  const walk = panel.state().items.find(item => item.title === '산책')!;
  assert.equal((await panel.action({ type: 'cancel', kind: walk.kind, id: walk.id })).ok, true);
  assert.deepEqual(panel.today().upcoming.map(row => row.title), ['약']);
  assert.equal(week().weeklyLine, '일정 2건 · 공동 최다 화·수 각 1건');
  // The 09:00 occurrence rings, the user answers not-yet: it waits as today's re-reminder with its original time.
  now = at(9); timers.tick(); schedules.tick(); panel.sync();
  const pill = panel.state().items.find(item => item.title === '약' && item.status === 'due')!;
  assert.ok(pill, 'today\'s occurrence rang');
  assert.equal(panel.acknowledge({ kind: pill.kind, id: pill.id }), true);
  assert.equal((await panel.action({ type: 'later', kind: pill.kind, id: pill.id, round: 0, delayMs: 300000 })).ok, true);
  today = panel.today();
  assert.deepEqual(today.attention.map(row => [row.time, row.title, row.note]), [['09:00', '약', '알람 · 다시 알림 09:05 · 반복 (매일)']]);
  assert.equal(today.next?.label, '09:05 약 다시 알림');
  assert.equal(today.upcoming.length, 0, 'tomorrow\'s occurrence is not today');
  assert.equal(week().weeklyLine, '일정 3건 · 최다 수요일 (2건)');
  // Stopping the repeat ends today's waiting occurrence too, so nothing is left on the card.
  const rule = schedules.recurrences().find(r => r.content === '약')!;
  assert.equal((await panel.action({ type: 'stop-repeat', kind: pill.kind, id: pill.id, recurrenceId: rule.id })).ok, true);
  today = panel.today();
  assert.equal(today.empty, true); assert.equal(today.next, null);
  const walkRule = schedules.recurrences().find(r => r.content === '산책')!;
  const walkNext = schedules.views().find(row => row.recurrence?.id === walkRule.id)!;
  assert.equal((await panel.action({ type: 'stop-repeat', kind: walkNext.kind, id: walkNext.id, recurrenceId: walkRule.id })).ok, true);
  assert.equal(week().weeklyLine, '일정 0건');
  child = false;
  assert.equal(week().weeklyLine, undefined);
});

test('stopping a repeat after today\'s occurrence was answered 했어요 keeps that result and today\'s done list (2026-10-23 audit item 1)', async t => {
  const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-today-stop-done-'));
  let now = at(8);
  const timers = new TimerService(new TimerRepository(directory), { wall: () => now, monotonic: () => now }, report => report('failed'), () => {});
  const schedules = new ReminderService(new ScheduleRepository(directory), () => now, (_row, report) => report('shown'), () => {});
  const followups = new FollowupService(new FollowupRepository(directory), () => now);
  const panel = new PanelController(timers, schedules, followups, () => 'baby', () => {}, async () => ({ ok: false, message: 'test' }), () => now);
  t.after(() => { timers.dispose(); schedules.dispose(); followups.dispose(); rmSync(directory, { recursive: true, force: true }); });
  assert.equal(schedules.preview('pill', '매일 오전 9시 약 알람').ok, true); assert.equal(schedules.confirm('pill').ok, true);
  now = at(9); timers.tick(); schedules.tick(); panel.sync();
  const pill = panel.state().items.find(item => item.title === '약' && item.status === 'due')!;
  assert.equal(panel.acknowledge({ kind: pill.kind, id: pill.id }), true);
  assert.equal((await panel.action({ type: 'done', kind: pill.kind, id: pill.id, round: 0 })).ok, true);
  const record = () => followups.records().find(row => row.id === pill.id)!;
  assert.equal(record().status, 'done'); assert.equal(record().completedAt, now);
  assert.deepEqual(panel.today().done.map(row => row.title), ['약']);
  // The rule stops: tomorrow's occurrence is cancelled, today's answered one and its result record stay as history.
  const rule = schedules.recurrences().find(r => r.content === '약')!;
  const tomorrow = schedules.records().find(row => row.recurrence?.id === rule.id && row.status === 'pending')!;
  const stop = await panel.action({ type: 'stop-repeat', kind: pill.kind, id: tomorrow.id, recurrenceId: rule.id });
  assert.equal(stop.ok, true); assert.match(stop.message, /지난 기록은 남아 있어요/);
  assert.equal(schedules.recurrences()[0].status, 'stopped');
  assert.deepEqual(schedules.records().filter(row => row.recurrence?.id === rule.id).map(row => [row.id, row.status]), [[pill.id, 'acknowledged'], [tomorrow.id, 'cancelled']]);
  assert.equal(record().status, 'done'); assert.equal(record().completedAt, now);
  assert.equal(followups.records().find(row => row.id === tomorrow.id), undefined, 'a never-rung occurrence has no result record');
  const today = panel.today();
  assert.deepEqual(today.done.map(row => row.title), ['약']); assert.equal(today.empty, true, 'empty means no remaining work; done history still shows');
  assert.deepEqual(today.attention, []); assert.deepEqual(today.upcoming, []);
  // sync() afterwards does not revisit the answered row: a cancelled schedule row cancels its record, an acknowledged one never does.
  panel.sync(); assert.equal(record().status, 'done');
});

// 2026-10-26 A3 — 2026-10-20 (화) 09:00 is the reference point of these tests.
test('day questions: 내일·모레·이번 주·다음 주·N일·N월 N일·YYYY-MM-DD read with the same bodies; registrations do not', () => {
  const now = at(9);
  const range = (text: string) => parseDayQuestion(text, now);
  assert.deepEqual(range('내일 뭐 있어?'), { start: at(0, 0, 21), end: at(0, 0, 22), scope: 'day', word: '내일' });
  assert.deepEqual(range('모레 일정'), { start: at(0, 0, 22), end: at(0, 0, 23), scope: 'day', word: '모레' });
  assert.deepEqual(range('이번 주 할 일 알려줘'), { start: at(0), end: at(0, 0, 26), scope: 'week', word: '이번 주' }, 'this week runs to the coming Monday');
  assert.deepEqual(range('이번주 계획'), { start: at(0), end: at(0, 0, 26), scope: 'week', word: '이번 주' });
  assert.deepEqual(range('다음 주 일정은?'), { start: at(0, 0, 26), end: new Date(2026, 10, 2).getTime(), scope: 'week', word: '다음 주' });
  assert.deepEqual(range('28일 일정'), { start: at(0, 0, 28), end: at(0, 0, 29), scope: 'day', word: '10월 28일' });
  assert.deepEqual(range('3일 할 일'), { start: new Date(2026, 10, 3).getTime(), end: new Date(2026, 10, 4).getTime(), scope: 'day', word: '11월 3일' }, 'a passed day of month means next month');
  assert.deepEqual(range('20일 뭐 있어?'), { ...localDay(now), scope: 'today', word: '오늘' }, "today's number is today");
  assert.deepEqual(range('11월 3일 일정 알려줘'), { start: new Date(2026, 10, 3).getTime(), end: new Date(2026, 10, 4).getTime(), scope: 'day', word: '11월 3일' });
  assert.deepEqual(range('2026-12-25 일정'), { start: new Date(2026, 11, 25).getTime(), end: new Date(2026, 11, 26).getTime(), scope: 'day', word: '12월 25일' });
  assert.equal(range('오늘 뭐 있어?')?.scope, 'today');
  assert.equal(range('내일 리마인더')?.word, '내일', 'a kind word alone asks for that day (2026-10-28 field item 19)');
  assert.equal(range('내일알람 뭐 있어')?.word, '내일');
  for (const text of ['내일 오후 3시 알람', '28일 서류 마감 알림', '내일 오후 일정', '13월 1일 일정', '32일 일정', '2026-02-30 일정', '내일', '일정', '내일 뭐해?', '내일 7시 알람', '내일 알람 맞춰줘', 3, null])
    assert.equal(range(text as string), null, String(text));
  assert.equal(todayQuestionHint('내일 일정 알려줘'), null, 'a readable day question gets no hint');
  assert.equal(todayQuestionHint('다음 달 일정 알려줘'), TODAY_QUESTION_HINT);
  assert.equal(parseDayQuestion('다음주 일정', now)?.word, '다음 주');
});

test('a tomorrow or week card lists only that range: no answers-needed or timers, upcoming inside the range, done inside the range', () => {
  const now = at(9);
  const items = [
    item('missed', 'reminder', at(8), 'due'),
    item('tea', 'timer', at(9, 5), 'pending', { remainingMs: 300000 }),
    item('today-lunch', 'alarm', at(12, 30)),
    item('tomorrow-dentist', 'reminder', at(14, 0, 21)),
    item('tomorrow-late', 'alarm', at(20, 0, 21)),
    item('sunday-run', 'alarm', at(7, 0, 25)),
    item('next-monday', 'alarm', at(9, 0, 26)),
  ];
  const done = [followup('yesterday-done', 'alarm', 'done', { completedAt: at(7, 0, 19) }), followup('today-done', 'alarm', 'done', { completedAt: at(8, 30) })];
  const tomorrow = buildTodaySummary(items, done, now, parseDayQuestion('내일 일정', now)!);
  assert.equal(tomorrow.title, '내일 한눈에 보기'); assert.equal(tomorrow.dateLabel, '10월 21일 (수)');
  assert.deepEqual(tomorrow.attention, []); assert.deepEqual(tomorrow.timers, []); assert.deepEqual(tomorrow.done, []);
  assert.deepEqual(tomorrow.upcoming.map(row => [row.title, row.time]), [['tomorrow-dentist', '14:00'], ['tomorrow-late', '20:00']], 'inside one day the lines carry the clock only');
  assert.equal(tomorrow.upcomingLabel, '내일 예정'); assert.equal(tomorrow.empty, false);
  assert.deepEqual(tomorrow.next, { key: 'reminder:tomorrow-dentist', label: '14:00 tomorrow-dentist', left: '29시간 뒤' });
  const week = buildTodaySummary(items, done, now, parseDayQuestion('이번 주 일정', now)!);
  assert.equal(week.scope, 'week'); assert.equal(week.dateLabel, '10월 20일 (화) ~ 10월 25일 (일)');
  assert.equal(week.attention.length, 1); assert.equal(week.timers.length, 1, 'the week contains now, so answers needed and timers show');
  assert.deepEqual(week.upcoming.map(row => row.time), ['12:30', '10/21 14:00', '10/21 20:00', '10/25 07:00'], 'next Monday is out; other days carry M/D');
  assert.deepEqual(week.done.map(row => row.title), ['today-done'], 'yesterday is before this week start (today)');
  assert.equal(week.doneLabel, '이번 주 한 일');
  const emptyTomorrow = buildTodaySummary([item('today-lunch', 'alarm', at(12, 30))], done, now, parseDayQuestion('내일 뭐 있어', now)!);
  assert.equal(emptyTomorrow.empty, true); assert.equal(emptyTomorrow.emptyText, '내일 일정이 없어요.');
  const today = buildTodaySummary(items, done, now);
  assert.equal(today.title, '오늘 한눈에 보기'); assert.equal(today.upcomingLabel, '오늘 예정');
  assert.equal(buildTodaySummary([], done, now).emptyText, '오늘 남은 일정은 없고, 1개를 끝냈어요.');
});
