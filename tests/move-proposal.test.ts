import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MOVE_PROPOSAL, parseProposalToggle, proposalLabel, proposalOpen, proposalsResting, tomorrowAt, type ProposalSettings } from '../src/assistant/move-proposal';
import { PanelController } from '../src/assistant/panel-controller';
import { panelAction } from '../src/assistant/panel-input';
import { TaskService } from '../src/assistant/tasks';
import { TimerService } from '../src/assistant/timer';
import { TimerRepository } from '../src/storage/timer-repository';
import { ReminderService } from '../src/assistant/reminders';
import { ScheduleRepository } from '../src/storage/schedule-repository';
import { FollowupService } from '../src/assistant/followup';
import { FollowupRepository, validFollowup } from '../src/storage/followup-repository';
import { becomeChild, initialGrowth, markChildReady, setProposals, validateGrowth, type Growth } from '../src/pet/growth';
import type { FollowupRecord } from '../src/shared/followup';

const DAY = 24 * 60 * 60 * 1000, MIN = 60_000;
const START = new Date(2026, 9, 16, 10).getTime();
function setup(t: test.TestContext, directory = mkdtempSync(path.join(tmpdir(), 'jarvis-move-proposal-'))) {
  const clock = { now: START };
  const timers = new TimerService(new TimerRepository(directory), { wall: () => clock.now, monotonic: () => clock.now }, report => report('failed'), () => {});
  const schedules = new ReminderService(new ScheduleRepository(directory), () => clock.now, (_row, report) => report('failed'), () => {});
  const followups = new FollowupService(new FollowupRepository(directory), () => clock.now);
  const controller = new PanelController(timers, schedules, followups, () => 'baby', () => {}, async () => ({ ok: false, message: 'x' }), () => clock.now);
  let settings: ProposalSettings | null = { on: true, since: 0 };
  controller.allowProposals(() => settings);
  t.after(() => { timers.dispose(); schedules.dispose(); followups.dispose(); rmSync(directory, { recursive: true, force: true }); });
  const add = (id: string, text: string) => { assert.equal(schedules.preview(id, text).ok, true, text); assert.equal(schedules.confirm(id).ok, true, text); };
  /** Let a one-time item ring on time, show its card after two minutes, then answer 아직이에요 `times` times. */
  const ringAndDefer = async (kind: 'alarm' | 'reminder', id: string, times: number) => {
    const row = schedules.records().find(r => r.id === id)!;
    clock.now = Math.max(clock.now, row.dueAt + 10_000); schedules.tick(); controller.state();
    clock.now += 2 * MIN;
    for (let i = 0; i < times; i++) {
      const card = controller.state().card!;
      assert.equal(card.id, id);
      assert.equal((await controller.action({ kind, id, type: 'later', round: card.round, delayMs: 5 * MIN })).ok, true);
      clock.now += 5 * MIN; followups.tick();
    }
  };
  return { directory, clock, timers, schedules, followups, controller, add, ringAndDefer,
    setSettings: (next: ProposalSettings | null) => { settings = next; } };
}
const record = (id: string, extra: Partial<FollowupRecord> = {}): FollowupRecord => ({
  kind: 'reminder', id, title: id, dueAt: START, firstProcessedAt: START, acknowledgedAt: null, status: 'active', round: 2,
  rounds: [0, 1, 2].map(n => ({ number: n, dueAt: START, processedAt: START, acknowledgedAt: null, delivery: 'failed' as const, answer: n < 2 ? 'not-yet' as const : null })),
  nextReminderAt: null, cardAt: START, notYetCount: 2, completedAt: null, undo: null, ...extra });

test('tomorrow keeps the item\'s own clock time; labels and the on/off sentences are plain', () => {
  const now = new Date(2026, 9, 16, 23, 30).getTime();
  assert.equal(tomorrowAt(new Date(2026, 9, 16, 9, 5).getTime(), now), new Date(2026, 9, 17, 9, 5).getTime());
  assert.equal(tomorrowAt(new Date(2026, 9, 14, 21, 0).getTime(), now), new Date(2026, 9, 17, 21, 0).getTime(), 'from today, not from the old date');
  assert.equal(proposalLabel(new Date(2026, 9, 17, 9, 5).getTime(), now), '내일 09:05');
  assert.equal(proposalLabel(new Date(2026, 9, 20, 18, 0).getTime(), now), '10월 20일 18:00');
  for (const text of ['제안 그만', '제안그만해', '제안 하지 마', '제안하지 마세요.', '먼저 제안 그만', '제안 꺼', '제안은 그만', '제안하지 말아줘', '그만 제안해', '제안 좀 그만', '제안 그만!', '제안 안 해도 돼', '제안 끄기']) assert.equal(parseProposalToggle(text), false, text);
  for (const text of ['제안 다시 해 줘', '제안 다시 해줘', '제안 켜', '먼저 제안 다시 해 줘', '제안 다시 시작', '제안 다시', '다시 제안해 줘', '제안 다시 켜줘', '제안 켜 줘']) assert.equal(parseProposalToggle(text), true, text);
  for (const text of ['제안', '그만', '제안서 그만 써', '제안 해줘', '제안해 줘', '다시', '회의 알람 취소해', '그만 먹어', '', 3, null]) assert.equal(parseProposalToggle(text), null, String(text));
});

test('pure rule: needs a waiting card of a one-time item put off twice, at most two a day, and rests after two refusals', () => {
  const on = { on: true, since: 0 };
  assert.equal(MOVE_PROPOSAL.afterNotYet, 2);
  assert.equal(proposalOpen(record('a'), [], START, on, true), true);
  assert.equal(proposalOpen(record('a'), [], START, null, true), false, 'never before the child stage');
  assert.equal(proposalOpen(record('a'), [], START, { on: false, since: 0 }, true), false, 'switched off');
  assert.equal(proposalOpen(record('a'), [], START, on, false), false, 'repeat occurrences have no single time to move');
  assert.equal(proposalOpen(record('a', { notYetCount: 1 }), [], START, on, true), false, 'once is not yet a pattern');
  assert.equal(proposalOpen(record('a', { kind: 'timer' }), [], START, on, true), false);
  assert.equal(proposalOpen(record('a', { cardAt: START + 1 }), [], START, on, true), false, 'only on a card that is showing');
  assert.equal(proposalOpen(record('a', { proposal: { shownAt: START - 1, answer: 'declined', answeredAt: START } }), [], START, on, true), false, 'once per item');
  // An unanswered suggestion stays even if the switch is turned off meanwhile.
  assert.equal(proposalOpen(record('a', { proposal: { shownAt: START, answer: null, answeredAt: null } }), [], START, { on: false, since: 0 }, true), true);
  const shown = (id: string, at: number, answer: 'moved' | 'declined' | 'passed' | null = 'moved') =>
    record(id, { status: answer === 'moved' ? 'cancelled' : 'active', proposal: { shownAt: at, answer, answeredAt: answer ? at : null } });
  assert.equal(proposalOpen(record('c'), [shown('a', START - MIN), shown('b', START - MIN)], START, on, true), false, 'two today already');
  assert.equal(proposalOpen(record('c'), [shown('a', START - DAY), shown('b', START - MIN)], START, on, true), true, 'yesterday does not count');
  assert.equal(proposalOpen(record('c'), [], START, on, true, true), true, 'morning uses just one of the two slots');
  assert.equal(proposalOpen(record('c'), [shown('b', START - MIN)], START, on, true, true), false, 'one morning and one move exhaust the shared cap');
  const refused = [shown('a', START - 2 * DAY, 'declined'), shown('b', START - DAY, 'passed')];
  assert.equal(proposalsResting(refused, START, 0), true);
  assert.equal(proposalOpen(record('c'), refused, START, on, true), false);
  const restEnds = START - DAY + 4 * DAY;
  assert.equal(proposalsResting(refused, restEnds - 1, 0), true);
  assert.equal(proposalsResting(refused, restEnds, 0), false, 'four days after the second refusal');
  assert.equal(proposalsResting([...refused, shown('m', START - 1, 'moved')], START, 0), false, 'an accepted one breaks the run');
  assert.equal(proposalsResting([shown('a', START - 2 * DAY, 'declined'), shown('d', START - DAY, null), shown('b', START - MIN, 'passed')], START, 0), true,
    '했어요/취소 leave a shown suggestion unanswered and do not interrupt the run');
  assert.equal(proposalsResting(refused, START, START - DAY / 2), false, 'turning suggestions back on starts a fresh count');
});

test('a child sees the suggestion on the third card of a one-time reminder; the baby, a switched-off child and a repeat do not', async t => {
  const s = setup(t);
  s.add('r', '오늘 오전 10시 5분 약 먹기 리마인더');
  s.setSettings(null);
  await s.ringAndDefer('reminder', 'r', 2);
  assert.equal(s.controller.state().card?.proposal ?? null, null, 'the baby stage never shows it');
  s.setSettings({ on: false, since: 0 });
  assert.equal(s.controller.state().card?.proposal ?? null, null, 'switched off');
  assert.equal(s.followups.records().find(r => r.id === 'r')!.proposal, undefined, 'nothing recorded while hidden');
  s.setSettings({ on: true, since: 0 });
  const card = s.controller.state().card!;
  assert.equal(card.id, 'r'); assert.equal(card.round, 2);
  assert.deepEqual(card.proposal, { tomorrowAt: new Date(2026, 9, 17, 10, 5).getTime(), tomorrowLabel: '내일 10:05' });
  const shownAt = s.followups.records().find(r => r.id === 'r')!.proposal!.shownAt;
  s.clock.now += MIN; s.controller.state();
  assert.equal(s.followups.records().find(r => r.id === 'r')!.proposal!.shownAt, shownAt, 'recorded once, when first shown');
});

test('a repeat occurrence put off twice never gets the suggestion, even for a child', async t => {
  const s = setup(t);
  s.add('w', '매일 오전 10시 5분 물 마시기 리마인더');
  const occurrence = s.schedules.records().find(r => r.recurrence && r.status === 'pending')!;
  await s.ringAndDefer('reminder', occurrence.id, 2);
  const card = s.controller.state().card!;
  assert.equal(card.id, occurrence.id); assert.equal(card.round, 2);
  assert.equal(card.proposal, null);
  assert.equal(s.followups.records().find(r => r.id === occurrence.id)!.proposal, undefined);
});

test('「내일 같은 시각」 moves the item: a new pending reminder, the old one recorded as moved (not done), urgency and holds released', async t => {
  const s = setup(t);
  s.add('r', '오늘 오전 10시 5분 약 먹기 리마인더');
  await s.ringAndDefer('reminder', 'r', 2);
  assert.equal(s.controller.attention().level, 2, 'two 아직이에요 mean strong urgency');
  const card = s.controller.state().card!;
  const reply = await s.controller.action({ kind: 'reminder', id: 'r', type: 'move', at: card.proposal!.tomorrowAt });
  assert.equal(reply.ok, true); assert.match(reply.message, /2026-10-17 10:05으로 옮겼어요/);
  const old = s.followups.records().find(r => r.id === 'r')!;
  assert.equal(old.status, 'cancelled'); assert.equal(old.completedAt, null, 'not recorded as done');
  assert.equal(old.proposal?.answer, 'moved');
  const moved = s.schedules.records().filter(r => r.content === '약 먹기' && r.status === 'pending');
  assert.equal(moved.length, 1); assert.equal(moved[0].dueAt, card.proposal!.tomorrowAt); assert.equal(moved[0].kind, 'reminder');
  assert.deepEqual(s.controller.attention(), { holdLife: false, level: 0, intervalSeconds: 60 });
  assert.equal(s.controller.state().card, null);
  assert.ok(s.controller.state().items.some(i => i.id === moved[0].id && i.status === 'pending'), 'the moved item is in the list');
  assert.equal((await s.controller.action({ kind: 'reminder', id: 'r', type: 'move', at: card.proposal!.tomorrowAt })).ok, false, 'answered once');
});

test('「직접 정하기」 reads the typed time first and changes nothing until 옮기기', async t => {
  const s = setup(t);
  s.add('a', '오늘 오전 10시 5분 보고서 알람');
  await s.ringAndDefer('alarm', 'a', 2);
  s.controller.state();
  const before = s.schedules.records().length;
  const check = await s.controller.action({ kind: 'alarm', id: 'a', type: 'move-check', input: '내일 오후 3시' });
  assert.equal(check.ok, true); assert.equal(check.moveAt, new Date(2026, 9, 17, 15).getTime());
  assert.match(check.message, /내일 15:00으로 옮길까요\? 아직 바꾸지 않았어요/);
  assert.equal(s.schedules.records().length, before, 'checking changes nothing');
  for (const input of ['매일 오전 9시', '내일 9시', '오늘 오전 9시', '내일']) {
    const refused = await s.controller.action({ kind: 'alarm', id: 'a', type: 'move-check', input });
    assert.equal(refused.ok, false, input); assert.equal(refused.moveAt, undefined);
  }
  assert.match((await s.controller.action({ kind: 'alarm', id: 'a', type: 'move-check', input: '내일 9시' })).message, /오전·오후를 붙여 적어 주세요/,
    'the card has no 오전/오후 buttons, so it asks for the word');
  assert.equal((await s.controller.action({ kind: 'alarm', id: 'a', type: 'move', at: s.clock.now - 1 })).ok, false, 'a past time is refused');
  assert.equal(s.followups.records().find(r => r.id === 'a')!.status, 'active');
  assert.equal((await s.controller.action({ kind: 'alarm', id: 'a', type: 'move', at: check.moveAt! })).ok, true);
  assert.equal(s.schedules.records().filter(r => r.content === '보고서' && r.status === 'pending')[0].dueAt, check.moveAt);
});

test('「직접 정하기」 reads only the typed words: a weekday in the item content neither decides nor blocks the time (2026-10-29)', async t => {
  const s = setup(t);
  s.add('a', '오늘 오전 10시 5분 화요일 회의 자료 알람');
  await s.ringAndDefer('alarm', 'a', 2);
  s.controller.state();
  const check = await s.controller.action({ kind: 'alarm', id: 'a', type: 'move-check', input: '오후 3시' });
  assert.equal(check.ok, true, check.message); assert.equal(check.moveAt, new Date(2026, 9, 16, 15).getTime());
  const typed = await s.controller.action({ kind: 'alarm', id: 'a', type: 'move-check', input: '다음 주 화요일 오전 9시' });
  assert.equal(typed.ok, false); assert.match(typed.message, /요일로 말한 날은 아직 못 알아들어요/);
});

test('괜찮아요 keeps the item as it is; 아직이에요 with the suggestion on screen counts as a refusal; 했어요 does not', async t => {
  const s = setup(t);
  s.add('a', '오늘 오전 10시 5분 보고서 알람');
  s.add('b', '오늘 오전 10시 6분 운동 알람');
  await s.ringAndDefer('alarm', 'a', 2);
  s.controller.state();
  const declined = await s.controller.action({ kind: 'alarm', id: 'a', type: 'decline-proposal' });
  assert.equal(declined.ok, true); assert.match(declined.message, /그대로 둘게요/);
  const a = s.followups.records().find(r => r.id === 'a')!;
  assert.equal(a.proposal?.answer, 'declined'); assert.equal(a.status, 'active');
  assert.equal(s.controller.state().card?.proposal ?? null, null, 'the card keeps its usual three answers');
  assert.equal((await s.controller.action({ kind: 'alarm', id: 'a', type: 'done', round: a.round })).ok, true);
  await s.ringAndDefer('alarm', 'b', 2);
  const b = s.controller.state().card!;
  assert.equal(b.id, 'b'); assert.ok(b.proposal, 'second suggestion of the day');
  assert.equal((await s.controller.action({ kind: 'alarm', id: 'b', type: 'later', round: b.round, delayMs: 5 * MIN })).ok, true);
  assert.equal(s.followups.records().find(r => r.id === 'b')!.proposal?.answer, 'passed');
  // Two refusals in a row, as stored: no new suggestion for four days, unless the switch is turned back on.
  const stored = s.followups.records();
  assert.equal(proposalsResting(stored, s.clock.now, 0), true);
  assert.equal(proposalsResting(stored, s.clock.now + 4 * DAY - 1, 0), true);
  assert.equal(proposalsResting(stored, s.clock.now + 4 * DAY, 0), false);
  assert.equal(proposalsResting(stored, s.clock.now, s.clock.now), false);
  assert.equal(proposalOpen(record('next'), stored, s.clock.now + DAY, { on: true, since: 0 }, true), false);
});

test('stored suggestions are validated, survive a restart and older records without one stay readable', async t => {
  const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-move-proposal-'));
  const first = setup(t, directory);
  first.add('r', '오늘 오전 10시 5분 약 먹기 리마인더');
  await first.ringAndDefer('reminder', 'r', 2);
  first.controller.state();
  const shown = first.followups.records().find(r => r.id === 'r')!.proposal;
  assert.equal(shown?.answer, null);
  first.followups.dispose();
  const reopened = new FollowupService(new FollowupRepository(directory), () => first.clock.now);
  assert.deepEqual(reopened.records().find(r => r.id === 'r')!.proposal, shown);
  reopened.dispose();
  assert.equal(validFollowup(record('x')), true, 'no proposal field: an older record');
  assert.equal(validFollowup(record('x', { proposal: { shownAt: START, answer: 'moved', answeredAt: START } })), false, 'moved must be closed');
  assert.equal(validFollowup(record('x', { proposal: { shownAt: START, answer: 'declined', answeredAt: null } })), false);
  assert.equal(validFollowup(record('x', { proposal: { shownAt: START, answer: null, answeredAt: START } })), false);
  assert.equal(validFollowup(record('x', { proposal: { shownAt: START, answer: 'passed', answeredAt: START - 1 } })), false);
});

test('card actions from the window are checked: times, typed text and kinds', () => {
  assert.deepEqual(panelAction({ kind: 'alarm', id: 'a', type: 'move', at: START }), { kind: 'alarm', id: 'a', type: 'move', at: START });
  assert.deepEqual(panelAction({ kind: 'reminder', id: 'a', type: 'move-check', input: '내일 9시' }), { kind: 'reminder', id: 'a', type: 'move-check', input: '내일 9시' });
  assert.deepEqual(panelAction({ kind: 'alarm', id: 'a', type: 'decline-proposal' }), { kind: 'alarm', id: 'a', type: 'decline-proposal' });
  for (const bad of [{ kind: 'timer', id: 'a', type: 'move', at: START }, { kind: 'alarm', id: 'a', type: 'move', at: 1.5 }, { kind: 'alarm', id: 'a', type: 'move', at: '1' },
    { kind: 'alarm', id: 'a', type: 'move-check', input: '' }, { kind: 'alarm', id: 'a', type: 'move-check', input: 'x'.repeat(61) },
    { kind: 'timer', id: 'a', type: 'decline-proposal' }]) assert.throws(() => panelAction(bad), /INVALID/, JSON.stringify(bad));
});

test('the 먼저 제안하기 switch belongs to the child and restarts the count when turned back on', () => {
  const ready = markChildReady(initialGrowth(), 10);
  assert.throws(() => setProposals(ready, false, 20), /GROWTH_NOT_CHILD/);
  const child = becomeChild(ready, 20);
  const off = setProposals(child, false, 30);
  assert.deepEqual(off.proposals, { on: false, since: 30 }); validateGrowth(off);
  assert.deepEqual(setProposals(off, true, 40).proposals, { on: true, since: 40 });
  for (const bad of [{ ...ready, proposals: { on: true, since: 10 } }, { ...child, proposals: { on: 'yes', since: 30 } }, { ...child, proposals: { on: true, since: 5 } }])
    assert.throws(() => validateGrowth(bad as unknown as Growth), /INVALID_GROWTH/);
});


test('morning checks today schedules, pending date-only tasks and the shared cap, without showing a move proposal', async t => {
  const s = setup(t);
  const tasks = new TaskService(s.directory, () => s.clock.now);
  s.controller.useTasks(tasks);
  t.after(() => tasks.dispose());
  const addTask = (text: string) => {
    const draft = tasks.ask(text);
    assert.ok(draft?.kind === 'confirm');
    assert.equal(tasks.confirm(draft.token).ok, true);
  };
  assert.equal(s.controller.morningEligible(START), false);
  addTask('내일 빨래 추가해 줘');
  assert.equal(s.controller.morningEligible(START), false);
  addTask('오늘 종이 분리수거 추가해 줘');
  assert.equal(s.controller.morningEligible(START), true);
  s.clock.now += DAY;
  assert.equal(tasks.complete(tasks.records().find(row => row.text === '빨래')!.id).ok, true);
  assert.equal(s.controller.morningEligible(s.clock.now), true, 'unfinished older task still qualifies');
  assert.equal(tasks.complete(tasks.records().find(row => row.text === '종이 분리수거')!.id).ok, true);
  assert.equal(s.controller.morningEligible(s.clock.now), false);
  s.add('tomorrow', '내일 오후 5시 환기 알림');
  assert.equal(s.controller.morningEligible(s.clock.now), false);
  s.add('a', '오늘 오전 10시 5분 환기 리마인더');
  s.add('b', '오늘 오전 11시 물 주기 리마인더');
  s.add('c', '오늘 오후 5시 운동 리마인더');
  assert.equal(s.controller.morningEligible(s.clock.now), true);
  for (const id of ['a', 'b']) {
    await s.ringAndDefer('reminder', id, 2);
    const card = s.controller.state().card!;
    assert.ok(card.proposal);
    await s.controller.action({kind:'reminder', id, round:card.round, type:'decline-proposal'});
    await s.controller.action({kind:'reminder', id, round:card.round, type:'done'});
    s.clock.now += MIN;
  }
  assert.equal(s.controller.morningEligible(s.clock.now), false, 'two move offers leave no room even with work left');
  s.clock.now += DAY;
  assert.equal(proposalsResting(s.followups.records(), s.clock.now, 0), true);
  assert.equal(s.controller.morningEligible(s.clock.now), true, 'move rest does not stop the next day’s guidance');
});
