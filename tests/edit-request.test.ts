import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseEditRequest, editClockChoices, findEditCandidates, movedInstant } from '../src/assistant/edit-request';
import { PanelController } from '../src/assistant/panel-controller';
import { TimerService } from '../src/assistant/timer';
import { TimerRepository } from '../src/storage/timer-repository';
import { ReminderService } from '../src/assistant/reminders';
import { ScheduleRepository } from '../src/storage/schedule-repository';
import { FollowupService } from '../src/assistant/followup';
import { FollowupRepository } from '../src/storage/followup-repository';
import type { ScheduleRecord } from '../src/shared/schedule';
import type { EditCandidate } from '../src/shared/assistant-panel';
import { panelAction } from '../src/assistant/panel-input';

const req = (text: string) => { const r = parseEditRequest(text); assert.ok(r && r.ok, `${text}: ${r && !r.ok ? r.message : 'null'}`); return r.ok ? r.request : null!; };
const refused = (text: string, pattern: RegExp) => { const r = parseEditRequest(text); assert.ok(r && !r.ok, text); if (r && !r.ok) assert.match(r.message, pattern, text); };

test('repeat time edit requires child stage, explicit scope and a fresh confirmation; overlapping results stay independent', async t => {
  const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-repeat-edit-'));
  let now = new Date(2026, 9, 16, 10).getTime(), child = false;
  const timers = new TimerService(new TimerRepository(directory), { wall: () => now, monotonic: () => now }, report => report('failed'), () => {});
  const schedules = new ReminderService(new ScheduleRepository(directory), () => now, undefined, () => {}, { child: () => child });
  const followups = new FollowupService(new FollowupRepository(directory), () => now);
  const controller = new PanelController(timers, schedules, followups, () => 'baby', () => {}, async () => ({ ok: false, message: '' }), () => now);
  t.after(() => { timers.dispose(); schedules.dispose(); followups.dispose(); rmSync(directory, { recursive: true, force: true }); });
  for (const [id, sentence] of [['daily', '매일 11:00 물 마시기 알람'], ['another', '내일 12:00 운동 리마인더']]) {
    assert.ok(schedules.preview(id, sentence).ok);
    assert.ok(schedules.confirm(id).ok);
  }
  const first = schedules.views().find(row => row.recurrence)!;
  const target = { kind: 'alarm', id: first.id } as const;
  const edit = { ...target, type: 'repeat-time-preview', dueAt: first.dueAt, clock: '12:00' } as const;
  assert.throws(() => panelAction(edit), /INVALID_ACTION/);
  assert.throws(() => panelAction({ ...edit, scope: 'both' }), /INVALID_ACTION/);
  assert.throws(() => panelAction({ ...edit, scope: 'once', kind: 'timer' }), /INVALID_ACTION/);
  assert.equal(controller.state().items.find(item => item.id === first.id)?.canChangeRepeatTime, undefined);
  assert.match((await controller.action(panelAction({ ...edit, scope: 'once' }))).message, /어린이/);

  child = true;
  assert.equal(controller.state().items.find(item => item.id === first.id)?.canChangeRepeatTime, true);
  const draft = await controller.action(panelAction({ ...edit, scope: 'once' }));
  assert.ok(draft.repeatTimeToken);
  const confirm = { ...target, type: 'repeat-time-confirm', token: draft.repeatTimeToken } as const;
  assert.ok((await controller.action({ ...confirm, type: 'repeat-time-discard' })).ok);
  assert.equal((await controller.action(confirm)).ok, false);
  const expiring = await controller.action(panelAction({ ...edit, scope: 'once' }));
  assert.ok(expiring.repeatTimeToken);
  now = first.dueAt;
  const expired = await controller.action({ ...confirm, token: expiring.repeatTimeToken });
  assert.equal(expired.ok, false); assert.equal(expired.repeatTimeStale, true);
  assert.equal(controller.state().items.find(item => item.id === first.id)?.canChangeRepeatTime, undefined);
  schedules.tick(); controller.state();
  const next = schedules.views().find(row => row.recurrence && row.status === 'pending')!;
  const delayMs = 25 * 3_600_000;
  assert.ok((await controller.action({ type: 'later', ...target, round: 0, delayMs })).ok);
  const snoozed = followups.records().find(row => row.id === first.id);
  assert.equal(snoozed?.nextReminderAt, now + delayMs);
  assert.equal(controller.state().items.find(item => item.id === first.id)?.canChangeRepeatTime, undefined);
  assert.equal(controller.state().items.find(item => item.id === 'another')?.canChangeRepeatTime, undefined);
  const continuing = await controller.action(panelAction({ ...edit, id: next.id, dueAt: next.dueAt, scope: 'series' }));
  assert.ok(continuing.repeatTimeToken);
  assert.equal(schedules.recurrences()[0].hour, 11);
  const apply = { ...confirm, id: next.id, token: continuing.repeatTimeToken };
  assert.equal((await controller.action({ ...apply, id: first.id })).ok, false);
  assert.ok((await controller.action(apply)).ok);
  assert.equal((await controller.action(apply)).ok, false);
  assert.deepEqual(followups.records().find(row => row.id === first.id), snoozed);
  assert.deepEqual(controller.state().items.filter(item => item.dueAt === now + delayMs).map(item => item.id).sort(),
    ['another', first.id, next.id].sort());

  now += delayMs; schedules.tick(); controller.state();
  assert.deepEqual(followups.tick().map(notice => notice.id), [first.id]);
  assert.ok((await controller.action({ type: 'done', ...target, round: 1 })).ok);
  const complete = schedules.records().find(row => row.id === first.id);
  assert.ok((await controller.action({ type: 'stop-repeat', kind: 'alarm', id: next.id, recurrenceId: 'daily' })).ok);
  assert.deepEqual(schedules.records().find(row => row.id === first.id), complete);
  assert.deepEqual(controller.state().items.map(item => item.id), ['another']);
});

test('cancel sentences: content words, time, day, kind and 모두 are read; statements about the event count as the verb', () => {
  assert.deepEqual(req('오후 3시 회의 알람 삭제해'), { action: 'cancel', words: ['회의'], kind: 'alarm', day: undefined, clock: { hour: 15, minute: 0 }, all: false, to: undefined, deltaMs: undefined });
  assert.deepEqual(req('약속 취소됐어. 관련 알람과 일정 삭제').words, ['약속']);
  assert.equal(req('약속 취소됐어. 관련 알람과 일정 삭제').kind, undefined, '알람과 일정 means any kind');
  const today = req('오늘 설정된 알람들 모두 삭제해.');
  assert.deepEqual([today.words, today.kind, today.day?.word, today.all], [[], 'alarm', '오늘', true]);
  assert.deepEqual(req('내일 오전 10시 리마인더 지워줘').clock, { hour: 10, minute: 0 });
  assert.equal(req('내일 오전 10시 리마인더 지워줘').kind, 'reminder');
  assert.deepEqual(req('프로젝트 취소됐어. 이메일 확인하고 관련 일정들과 알람들 모두 삭제').words, ['프로젝트', '이메일']);
  assert.deepEqual(req('병원 예약 알림 빼줘').words, ['병원', '예약']);
  assert.deepEqual(req('약 알람 삭제').words, ['약'], 'one-syllable nouns stay');
  assert.deepEqual(req('물을 마시라는 리마인더 지워').words, ['물을', '마시라'], 'a trailing 는 is dropped; substring matching still finds 마시라는');
  assert.equal(req('회의 알람 취소해').action, 'cancel');
  for (const text of ['오후 3시 예약 취소 전화 리마인더', '내일 7시 알람', '뭐해', '오늘 뭐 있어?', '회의 미뤄졌어', '']) {
    const r = parseEditRequest(text);
    assert.ok(r === null || (!r.ok), `${text} must not be a cancel`);
  }
  assert.equal(parseEditRequest('오후 3시 예약 취소 전화 리마인더'), null, 'a cancel word inside new content is not a request about an existing item');
});

test('move sentences: a clock with 로/으로 is the target, N분·N시간 shift with 미뤄·당겨, pause is refused plainly', () => {
  const moved = req('회의 미뤄졌어. 4시 반으로 수정해줘');
  assert.deepEqual([moved.action, moved.words, moved.to], ['reschedule', ['회의'], { hour: 4, minute: 30, spoken: true, text: '4시 반' }]);
  assert.deepEqual(req('약 리마인더 30분 미뤄줘').deltaMs, 30 * 60_000);
  assert.deepEqual(req('운동 알람 1시간 당겨').deltaMs, -3_600_000);
  assert.deepEqual(req('운동 알람 오후 8시로 바꿔줘').to, { hour: 20, minute: 0, spoken: false, text: '오후 8시' });
  assert.deepEqual(req('오후 2시 회의 리마인더 16:30으로 옮겨').clock, { hour: 14, minute: 0 });
  assert.deepEqual(req('오후 2시 회의 리마인더 16:30으로 옮겨').to?.hour, 16);
  const sameClock = '금요일 7시 영어 공부, 7시로 바꿔 줘';
  assert.equal(editClockChoices(sameClock, req(sameClock).to!)[1].input, '금요일 7시 영어 공부 오후 7시로 바꿔 줘');
  for (const week of ['다음 주 금요일', '담주 금요일', '담주금욜', '다음주엔금요일', '다담주 금요일', '지난 주 금요일', '다음 금요일', '2주 뒤 금요일', '두 주 후 금요일']) {
    refused(`${week} 영어 공부 오후 7시로 바꿔 줘`, /주를 지정해/);
  }
  refused('담주 금요일 영어 공부 30분 미뤄 줘', /주를 지정해/);
  refused('회의 알람 바꿔줘', /언제로 옮길지/);
  refused('프로젝트 미뤄졌어. 04분기 개발현황 프로젝트 이름으로 되어있는 알람이나 리마인더 모두 일시정지해.', /일시정지는 아직/);
  refused('라면 타이머 취소해', /타이머는/);
});

test('child spoken repeat edits qualify a clock, select one pending occurrence and save only after an explicit scope and confirmation', async t => {
  const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-spoken-repeat-edit-'));
  let now = new Date(2026, 9, 14, 10).getTime(), child = false;
  const timers = new TimerService(new TimerRepository(directory), { wall: () => now, monotonic: () => now }, () => {}, () => {});
  const schedules = new ReminderService(new ScheduleRepository(directory), () => now, undefined, () => {}, { child: () => child });
  const followups = new FollowupService(new FollowupRepository(directory), () => now);
  const controller = new PanelController(timers, schedules, followups, () => 'baby', () => {}, async () => ({ ok: false, message: '' }), () => now);
  t.after(() => { timers.dispose(); schedules.dispose(); followups.dispose(); rmSync(directory, { recursive: true, force: true }); });
  for (const [id, text] of [
    ['a', '매주 금요일 16:00 영어 공부 리마인더'], ['b', '매주 금요일 17:00 영어 공부 알람'],
    ['partial', '매주 금요일 18:00 영어 단어 알람'], ['wed', '매주 수요일 16:00 영어 공부 알람'],
    ['multiday', '매주 수금 16:00 영어 공부 알람'],
    ['morning', '매주 금요일 07:00 도안 정리 리마인더'], ['evening', '매주 금요일 19:00 도안 정리 리마인더'],
    ['partial-once', '2026-10-16 18:00 영어 단어 리마인더'],
  ]) {
    assert.ok(schedules.preview(id, text).ok, text);
    assert.ok(schedules.confirm(id).ok);
  }
  const original = schedules.records();
  const proposal = (text: string) => {
    const result = controller.editPreview('edit', text);
    assert.ok(result?.kind === 'proposal', JSON.stringify(result));
    return result.proposal;
  };
  const submit = (target: NonNullable<EditCandidate['repeatTime']>, scope: 'once' | 'series') =>
    controller.action(panelAction({ ...target, type: 'repeat-time-preview', scope }));

  const sentence = '금요일 영어 공부 7시로 바꿔 줘';
  assert.equal(controller.editPreview('baby', sentence)?.kind, 'message');
  child = true;
  assert.deepEqual(proposal('금요일 7시 도안 정리 20:00으로 바꿔 줘').candidates.map(candidate => candidate.key),
    ['reminder:morning-20261016', 'reminder:evening-20261016']);
  assert.deepEqual(proposal('금요일 저녁 7시 도안 정리 20:00으로 바꿔 줘').candidates.map(candidate => candidate.key),
    ['reminder:evening-20261016']);
  const ambiguous = controller.editPreview('ambiguous', sentence);
  assert.ok(ambiguous?.kind === 'message');
  assert.deepEqual(ambiguous.clarification?.choices.map(choice => choice.label), ['오전 7:00', '오후 7:00']);
  assert.deepEqual(schedules.records(), original);
  const pick = proposal(ambiguous.clarification!.choices[1].input);
  assert.deepEqual(pick.candidates.map(candidate => candidate.key), ['reminder:a-20261016', 'alarm:b-20261016']);
  assert.equal(pick.allowAll, false);
  assert.deepEqual(proposal('매주 금요일 영어 공부를 이번 회차만 오후 7시로 바꿔 줘').candidates, pick.candidates);
  assert.equal((await controller.applyEdit(pick.token, pick.candidates.map(candidate => candidate.key))).ok, false);
  assert.equal((await controller.applyEdit(pick.token, [pick.candidates[0].key])).ok, false);
  const onceTarget = pick.candidates[0].repeatTime!;
  assert.equal(onceTarget.clock, '19:00');
  assert.throws(() => panelAction({ ...onceTarget, type: 'repeat-time-preview' }), /INVALID_ACTION/);
  const once = await submit(onceTarget, 'once');
  assert.ok(once.repeatTimeToken);
  assert.match(once.message, /16:00 → 19:00/);
  assert.deepEqual(schedules.records(), original);
  const confirm = (token: string) => controller.action(panelAction({ ...onceTarget, type: 'repeat-time-confirm', token }));
  assert.ok((await confirm(once.repeatTimeToken)).ok);
  assert.equal((await confirm(once.repeatTimeToken)).ok, false);
  const dates = () => controller.state().items.find(item => item.id === onceTarget.id)?.repeatPreview?.dates;
  assert.equal(schedules.records().find(record => record.id === onceTarget.id)?.localDateTime, '2026-10-16 19:00');
  assert.equal(schedules.recurrences().find(rule => rule.id === 'a')?.hour, 16);
  assert.deepEqual(dates()?.map(date => new Date(date).getHours()), [19, 16, 16]);
  assert.deepEqual(schedules.records().filter(record => record.id !== onceTarget.id), original.filter(record => record.id !== onceTarget.id));

  const narrowed = proposal('금욜 오후 7시 영어 공부를 저녁 여덟 시 반으로 조정해 줄래요?');
  assert.deepEqual(narrowed.candidates.map(candidate => candidate.key), ['reminder:a-20261016']);
  const seriesTarget = narrowed.candidates[0].repeatTime!;
  const series = await submit(seriesTarget, 'series');
  assert.ok(series.repeatTimeToken);
  assert.match(series.message, /이후 반복도.*16:00 → 20:30/);
  assert.deepEqual(dates()?.map(date => new Date(date).getHours()), [19, 16, 16]);
  assert.ok((await confirm(series.repeatTimeToken)).ok);
  assert.deepEqual(dates()?.map(date => new Date(date).getHours()), [20, 20, 20]);
  assert.equal(schedules.recurrences().find(rule => rule.id === 'a')?.minute, 30);

  for (const id of ['one-time-a', 'one-time-b']) {
    assert.ok(schedules.preview(id, '2026-10-16 21:00 영어 공부 리마인더').ok);
    assert.ok(schedules.confirm(id).ok);
  }
  const mixed = proposal('금요일 영어 공부 리마인더 22:00으로 바꿔 줘');
  assert.deepEqual(mixed.candidates.map(candidate => candidate.key), ['reminder:a-20261016']);
  assert.equal(mixed.checkList, true);
  assert.equal(mixed.allowAll, false);
  assert.equal((await controller.applyEdit(mixed.token, ['reminder:one-time-a', 'reminder:one-time-b'])).ok, false);
  assert.ok(controller.savePage({ kind: 'reminder', id: 'one-time-a' }, 'https://example.invalid/lesson').ok);
  const distinguished = proposal('금요일 영어 공부 리마인더 22:00으로 바꿔 줘');
  assert.deepEqual(distinguished.candidates.map(candidate => candidate.key), ['reminder:a-20261016', 'reminder:one-time-a', 'reminder:one-time-b']);
  assert.match(distinguished.candidates[1].detail, /웹페이지 연결됨/);
  assert.equal((await controller.applyEdit(distinguished.token, ['reminder:one-time-a', 'reminder:one-time-b'])).ok, false);
  assert.deepEqual(proposal('금요일 영어 공부 반복 리마인더 22:00으로 바꿔 줘').candidates.map(candidate => candidate.key), ['reminder:a-20261016']);

  const expiredTarget = proposal('금요일 영어 공부 리마인더 21시로 바꿔 줘').candidates[0].repeatTime!;
  const expiring = await submit(expiredTarget, 'series');
  assert.ok(expiring.repeatTimeToken);
  now = expiredTarget.dueAt;
  assert.equal((await confirm(expiring.repeatTimeToken)).repeatTimeStale, true);
  assert.equal((await submit(expiredTarget, 'once')).repeatTimeStale, true);
  assert.equal(schedules.recurrences().find(rule => rule.id === 'a')?.hour, 20);
  assert.equal(controller.editPreview('wrong-day', '토요일 영어 공부 오후 7시로 바꿔')?.kind, 'message');
  assert.equal(controller.editPreview('future-week', '다음 주 금요일 영어 공부 오후 7시로 바꿔')?.kind, 'message');
  assert.equal(controller.editPreview('relative', '금요일 영어 공부 반복 알림 30분 미뤄 줘')?.kind, 'message');
  schedules.tick();
  const pastTarget = controller.editPreview('past', '오늘 영어 공부 리마인더 20:00으로 바꿔 줘');
  assert.ok(pastTarget?.kind === 'message');
  assert.match(pastTarget.message, /이미 지난 시각/);
  assert.equal((await controller.applyEdit('past', ['reminder:one-time-a'])).ok, false);
  const pastSource = proposal('오늘 영어 공부 리마인더 22:00으로 바꿔 줘');
  assert.deepEqual(pastSource.candidates.map(candidate => candidate.key), ['reminder:one-time-a', 'reminder:one-time-b']);
  assert.equal(schedules.records().find(record => record.id === 'partial-once')?.status, 'due');
  now = new Date(2026, 9, 16, 21).getTime();
  assert.equal((await controller.applyEdit(pastSource.token, ['reminder:one-time-a'])).ok, false);
  assert.equal(schedules.records().find(record => record.id === 'one-time-a')?.status, 'due');
  assert.ok(!schedules.records().some(record => record.localDateTime === '2026-10-16 22:00'));
});

const row = (id: string, kind: ScheduleRecord['kind'], content: string, due: Date, extra: Partial<ScheduleRecord> = {}): ScheduleRecord => ({
  id, kind, content, dueAt: due.getTime(), localDateTime: `${due.getFullYear()}-${String(due.getMonth() + 1).padStart(2, '0')}-${String(due.getDate()).padStart(2, '0')} ${String(due.getHours()).padStart(2, '0')}:${String(due.getMinutes()).padStart(2, '0')}`,
  timeZone: 'Asia/Seoul', utcOffsetMinutes: 540, createdAt: 0, status: 'pending', reason: null, systemDelivery: 'not-requested', appDisplayed: false, recurrence: null, ...extra });

test('candidates: words match any content, time/day/kind narrow, repeats collapse to their rule for a cancel, nothing named gives null', () => {
  const now = new Date(2026, 9, 16, 10).getTime();
  const rows = [
    row('a', 'alarm', '회의 준비', new Date(2026, 9, 16, 15)),
    row('b', 'reminder', '회의 자료 보내기', new Date(2026, 9, 17, 9)),
    row('c', 'alarm', '약속', new Date(2026, 9, 16, 18)),
    row('d', 'alarm', '약', new Date(2026, 9, 16, 19), { recurrence: { id: 'rule-1', label: '매일' } }),
    row('e', 'alarm', '지난 회의', new Date(2026, 9, 15, 15), { status: 'acknowledged' }),
    row('f', 'reminder', '취소된 회의', new Date(2026, 9, 16, 16), { status: 'cancelled' }),
  ];
  const rules = [{ id: 'rule-1', kind: 'alarm' as const, content: '약', days: [0, 1, 2, 3, 4, 5, 6] as (0|1|2|3|4|5|6)[], hour: 19, minute: 0, label: '매일', timeZone: 'Asia/Seoul', createdAt: 0, status: 'active' as const }];
  const keys = (text: string) => findEditCandidates(req(text), rows, rules, now)?.map(c => c.key);
  assert.deepEqual(keys('회의 알람 취소해'), ['alarm:a']);
  assert.deepEqual(keys('회의 알림 다 지워'), ['alarm:a', 'reminder:b'], 'any kind, both days, finished and cancelled rows excluded');
  assert.deepEqual(keys('오후 3시 회의 알람 삭제해'), ['alarm:a']);
  assert.deepEqual(keys('내일 회의 리마인더 취소'), ['reminder:b']);
  assert.deepEqual(keys('오늘 설정된 알람들 모두 삭제해'), ['alarm:a', 'alarm:c', 'rule:rule-1'], 'the repeat occurrence today appears once as its rule');
  assert.deepEqual(keys('약 알람 삭제'), ['alarm:c', 'rule:rule-1'], '약 also matches 약속 by substring; the user picks on the button');
  assert.deepEqual(keys('없는거 알람 취소'), []);
  assert.deepEqual(keys('약을 알람 취소'), ['alarm:c', 'rule:rule-1'], '약을 also matches by 약');
  assert.equal(findEditCandidates(req('알람 취소해'), rows, rules, now), null, 'no words, time, day or 모두: ask which');
  assert.deepEqual(keys('약 알람 20시로 바꿔'), ['alarm:c'], 'a repeat occurrence is not movable; only the one-time 약속 row remains');
});

test('moved instant keeps the item day, resolves a spoken hour to the one still ahead, and refuses the past', () => {
  const now = new Date(2026, 9, 16, 10).getTime();
  const meeting = row('a', 'alarm', '회의', new Date(2026, 9, 16, 15));
  assert.deepEqual(movedInstant(req('회의 알람 4시 반으로 바꿔'), meeting, now), { dueAt: new Date(2026, 9, 16, 16, 30).getTime(), localDateTime: '2026-10-16 16:30', utcOffsetMinutes: 540 });
  assert.deepEqual(movedInstant(req('회의 알람 30분 미뤄'), meeting, now), { dueAt: new Date(2026, 9, 16, 15, 30).getTime(), localDateTime: '2026-10-16 15:30', utcOffsetMinutes: 540 });
  assert.equal((movedInstant(req('회의 알람 9시로 바꿔'), meeting, now) as { localDateTime: string }).localDateTime, '2026-10-16 21:00', '09:00 has passed, so a spoken 9시 means 21:00');
  assert.match((movedInstant(req('회의 알람 6시간 당겨'), meeting, now) as { message: string }).message, /이미 지난/);
  assert.equal((movedInstant(req('회의 알람 4시로 바꿔'), row('n', 'alarm', '회의', new Date(2026, 9, 17, 9)), now) as { message: string }).message, 'AMBIGUOUS', 'tomorrow both 04:00 and 16:00 are ahead');
});

test('controller: a spoken cancel proposes and changes nothing; pressing applies; a move inserts a new row and cancels the old one', async t => {
  const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-edit-'));
  let now = new Date(2026, 9, 16, 10).getTime();
  const timers = new TimerService(new TimerRepository(directory), { wall: () => now, monotonic: () => now }, report => report('failed'), () => {});
  const schedules = new ReminderService(new ScheduleRepository(directory), () => now, (_row, report) => report('failed'), () => {});
  const followups = new FollowupService(new FollowupRepository(directory), () => now);
  const controller = new PanelController(timers, schedules, followups, () => 'baby', () => {}, async () => ({ ok: false, message: 'x' }), () => now);
  t.after(() => { timers.dispose(); schedules.dispose(); followups.dispose(); rmSync(directory, { recursive: true, force: true }); });
  for (const [id, text] of [['m', '오늘 오후 3시 회의 준비 알람'], ['d', '내일 오전 9시 치과 리마인더'], ['w', '물 마시기 20분 뒤 알려줘']] as const) {
    assert.equal(schedules.preview(id, text).ok, true, text); assert.equal(schedules.confirm(id).ok, true, text);
  }
  assert.equal(controller.editPreview('t0', '오늘 7시 알람'), null, 'a registration is not an edit');
  // 2026-10-28 field item 18: a row that already rang and whose result was answered is hidden from the list, so it must not be a candidate.
  assert.equal(schedules.preview('old', '오늘 오전 10시 5분 옛날 회의 알람').ok, true); assert.equal(schedules.confirm('old').ok, true);
  now += 6 * 60_000; schedules.tick(); controller.state();
  const oldTask = controller.followups.records().find(r => r.id === 'old')!;
  assert.equal((await controller.action({ kind: 'alarm', id: 'old', type: 'done', round: oldTask.round })).ok, true);
  assert.equal(controller.state().items.some(i => i.id === 'old'), false, 'answered row is not in the list');
  const hidden = controller.editPreview('th', '옛날 알람 취소해');
  assert.equal(hidden?.kind, 'message'); if (hidden?.kind === 'message') assert.match(hidden.message, /찾지 못했어요/);
  assert.equal(schedules.records().find(r => r.id === 'old')?.status, 'due', 'the store row itself is untouched');
  const preview = controller.editPreview('t1', '회의 알람 취소해');
  assert.equal(preview?.kind, 'proposal');
  if (preview?.kind !== 'proposal') return;
  assert.deepEqual(preview.proposal.candidates.map(c => c.key), ['alarm:m']);
  assert.equal(schedules.views().length, 4, 'preview changes nothing (m, d, w and the rung-but-answered old row)');
  assert.equal((await controller.applyEdit('wrong', ['alarm:m'])).ok, false, 'a stale token applies nothing');
  const again = controller.editPreview('t1', '회의 알람 취소해');
  assert.equal(again?.kind, 'proposal');
  const applied = await controller.applyEdit('t1', ['alarm:m']);
  assert.equal(applied.ok, true); assert.match(applied.message, /취소했어요/);
  assert.deepEqual(schedules.views().map(r => r.id).sort(), ['d', 'old', 'w']);
  assert.equal((await controller.applyEdit('t1', ['alarm:m'])).ok, false, 'a proposal is consumed once');

  const move = controller.editPreview('t2', '치과 리마인더 오후 2시로 바꿔줘');
  assert.equal(move?.kind, 'proposal');
  if (move?.kind !== 'proposal') return;
  assert.equal(move.proposal.action, 'reschedule'); assert.match(move.proposal.candidates[0].detail, /→ 10-17 14:00/);
  const movedReply = await controller.applyEdit('t2', ['reminder:d']);
  assert.equal(movedReply.ok, true, movedReply.message);
  const live = schedules.views();
  assert.equal(live.length, 3);
  const dentist = live.find(r => r.content === '치과');
  assert.ok(dentist && dentist.id !== 'd' && dentist.localDateTime === '2026-10-17 14:00', 'new row at the new time');
  assert.equal(schedules.records().find(r => r.id === 'd')?.status, 'cancelled', 'old row kept as history');

  assert.equal(schedules.preview('x', '내일 오전 11시 세차 알람').ok, true); assert.equal(schedules.confirm('x').ok, true);
  const ambiguous = controller.editPreview('t3', '세차 알람 4시로 옮겨');
  assert.equal(ambiguous?.kind, 'message');
  if (ambiguous?.kind !== 'message') return;
  assert.deepEqual(ambiguous.clarification?.choices.map(c => c.label), ['오전 4:00', '오후 4:00'], 'tomorrow both instants are ahead, so ask');
  const chosen = controller.editPreview('t4', ambiguous.clarification!.choices[1].input);
  assert.equal(chosen?.kind, 'proposal');
  if (chosen?.kind === 'proposal') assert.match(chosen.proposal.candidates[0].detail, /→ 10-17 16:00/);
  assert.equal(controller.editPreview('t5', '세차 알람 30분 미뤄')?.kind, 'proposal');
  assert.equal(schedules.views().find(r => r.content === '세차')?.localDateTime, '2026-10-17 11:00', 'previewing a shift changes nothing');
});
