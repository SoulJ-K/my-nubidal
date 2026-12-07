import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { FollowupService } from '../src/assistant/followup';
import { PanelController } from '../src/assistant/panel-controller';
import { ReminderService } from '../src/assistant/reminders';
import { routeRequest } from '../src/assistant/request-route';
import { TimerService } from '../src/assistant/timer';
import { BabyAttentionMotion } from '../src/pet/baby-life';
import { EveningGuidance } from '../src/pet/evening-guidance';
import { MORNING, MorningGuidance } from '../src/pet/morning-guidance';
import { parseQuietCommand, QuietMode } from '../src/pet/quiet-mode';
import { FollowupRepository } from '../src/storage/followup-repository';
import { ScheduleRepository } from '../src/storage/schedule-repository';
import { TimerRepository } from '../src/storage/timer-repository';
import { quietProposalMuted, type FollowupRecord } from '../src/shared/followup';
import { proposalsResting } from '../src/assistant/move-proposal';

const minute = 60_000;
const start = new Date(2026, 10, 22, 10).getTime();
const startCommand = parseQuietCommand('30분 동안 조용히 해 줘')!;
const endCommand = parseQuietCommand('이제 괜찮아')!;

test('아기와 어린이 입력창에서 같은 문장을 받으며 비슷한 알람·타이머 제목은 조용히 명령으로 읽지 않는다', () => {
  for (const [input, minutes] of [
    ['30분 동안 조용히 해 줘', 30], ['5분만 좀 조용히 해줄래요?', 5], ['1시간 조용히 해 주세요.', 60],
    ['1440분 조용히', 1440],
  ] as const) {
    assert.deepEqual(parseQuietCommand(input), { kind: 'start', minutes });
    for (const child of [false, true]) assert.equal(routeRequest(input, child), 'timer', '입력창의 일반 문장 처리 경로');
  }
  for (const input of ['이제 괜찮아', '이제는 괜찮아요!']) assert.deepEqual(parseQuietCommand(input), { kind: 'end' });
  for (const input of ['30분 뒤 조용히 알람', '30분 조용히 타이머', '메모 이제 괜찮아', '-3분 조용히', '조용히 해 줘', null]) {
    assert.equal(parseQuietCommand(input), null);
  }
  const quiet = new QuietMode(() => start, () => 0);
  for (const input of ['0분 동안 조용히', '25시간 조용히 해 줘', '1441분 조용히']) {
    assert.equal(quiet.apply(parseQuietCommand(input)!).ok, false);
    assert.equal(quiet.active, false);
  }
});

test('기한에 해제되고 새 기간으로 다시 설정할 수 있으며, 해제 직후 밀린 몸짓이나 재촉을 몰아서 하지 않는다', () => {
  let now = start;
  const quiet = new QuietMode(() => now, () => now - start);
  const motion = new BabyAttentionMotion();
  const strong = { holdLife: true, level: 2 as const, intervalSeconds: 15, preference: 'bottom' as const };
  const stepMotion = () => motion.step(now - start, strong, quiet.active);

  assert.equal(quiet.apply(endCommand).ok, true);
  assert.equal(quiet.blocksOffers, false);
  assert.equal(stepMotion(), true);
  assert.equal(quiet.apply(startCommand).ok, true);
  assert.equal(stepMotion(), false, '진행 중인 강한 재촉도 중단');
  now += 3 * minute;
  assert.equal(quiet.apply(parseQuietCommand('0분 조용히')!).ok, false);
  assert.equal(quiet.active, true, '잘못된 요청은 진행 중인 모드를 바꾸지 않음');
  quiet.apply(parseQuietCommand('1분만 조용히')!);
  now = start + 4 * minute - 1;
  assert.equal(quiet.blocksOffers, true);
  assert.equal(stepMotion(), false);
  now += 1;
  assert.equal(quiet.active, false);
  assert.equal(quiet.suppressesDueCue(now - 1), true);
  assert.equal(quiet.suppressesDueCue(now), false);
  assert.equal(stepMotion(), false, '기존 재촉 간격을 두고 재개');
  now += minute;
  assert.equal(quiet.blocksOffers, false);
  assert.equal(stepMotion(), true);

  quiet.apply(startCommand);
  now += minute;
  quiet.apply(endCommand);
  assert.equal(quiet.active, false);
  assert.equal(quiet.blocksOffers, true);
  now += minute;
  quiet.apply(endCommand);
  assert.equal(quiet.blocksOffers, false, '이미 해제된 상태에서 다시 해제해도 대기를 추가하지 않음');
});

test('조용한 동안 합성 알람·타이머는 정시에, 직접 미룬 알림은 예약대로 전달하고, 제안은 새 회차에서만 다시 가능하다', async t => {
  const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-quiet-mode-'));
  let now = start;
  const clock = () => now;
  const quiet = new QuietMode(clock, () => now - start);
  const delivered: { id: string; at: number }[] = [];
  const timers = new TimerService(new TimerRepository(directory), { wall: clock, monotonic: clock }, (report, item) => {
    delivered.push({ id: item!.id, at: now });
    report('shown');
  }, () => {});
  const schedules = new ReminderService(new ScheduleRepository(directory), clock, (item, report) => {
    delivered.push({ id: item.id, at: now });
    report('shown');
  }, () => {});
  const store = new FollowupRepository(directory);
  const followups = new FollowupService(store, clock);
  quiet.restore(store);
  const panel = new PanelController(timers, schedules, followups, () => 'baby', () => {},
    async () => ({ ok: false, message: '' }), clock);
  panel.allowProposals(() => ({ on: true, since: 0 }), undefined, () => !quiet.active);
  const tickFollowups = () => followups.tick(dueAt => quiet.suppressesDueCue(dueAt));
  t.after(() => {
    timers.dispose(); schedules.dispose(); followups.dispose();
    rmSync(directory, { recursive: true, force: true });
  });

  assert.equal(quiet.apply(startCommand).ok, true);
  assert.equal(timers.submit('tea', '1분 타이머').ok, true);
  assert.equal(schedules.preview('sample', '오늘 오전 10시 1분 합성 알람').ok, true);
  assert.equal(schedules.confirm('sample').ok, true);
  now += minute - 1;
  timers.tick(); schedules.tick();
  assert.deepEqual(delivered, []);
  now += 1;
  timers.tick(); schedules.tick();
  const timerId = timers.views()[0].id;
  assert.deepEqual(delivered, [{ id: timerId, at: now }, { id: 'sample', at: now }]);
  now += 2 * minute;
  assert.equal((await panel.action({ kind: 'timer', id: timerId, type: 'done', round: 0 })).ok, true);
  now += 5_000; // 완료 되돌리기 카드의 우선 표시가 끝남.
  const postpone = (round: number) => panel.action({ kind: 'alarm', id: 'sample', type: 'later', round, delayMs: minute });
  for (let round = 0; round < 2; round++) {
    assert.equal(panel.state().card?.id, 'sample');
    assert.equal((await postpone(round)).ok, true);
    now += minute;
    const [notice] = tickFollowups();
    assert.equal(notice.dueAt, now);
    assert.equal(notice.round, round + 1);
    assert.equal(notice.quietCue, true, '전달과 어린이 장식 몸짓은 별개');
  }
  assert.equal(panel.attention().level, 2, '저장된 재촉 강도는 화면의 억제와 별개');
  assert.equal(panel.state().card?.proposal, null);
  assert.equal(followups.records().find(row => row.id === 'sample')!.proposal, undefined);
  quiet.apply(endCommand);
  assert.equal(panel.state().card?.proposal, null, '해제 직후 이전 회차를 제안하지 않음');
  now += minute;
  assert.equal(panel.state().card?.proposal, null, '대기 뒤에도 이전 회차를 제안하지 않음');
  assert.equal((await postpone(2)).ok, true, '일반 결과 카드 응답은 가능');
  now += minute;
  tickFollowups();
  assert.ok(panel.state().card?.proposal, '해제 이후 예약된 새 회차에서 기존 조건으로 제안 가능');
  assert.equal(quiet.apply(startCommand).ok, true);
  assert.equal(panel.state().card?.proposal, null, '이미 본 제안도 접힘');
  assert.equal((await panel.action({ kind: 'alarm', id: 'sample', type: 'decline-proposal' })).ok, false);
  assert.equal((await postpone(3)).ok, true);
  assert.equal(followups.records().find(row => row.id === 'sample')?.proposal?.answer, null,
    '숨겨진 제안에 대한 거절로 세지 않음');
  now += 30 * minute;
  quiet.checkpoint();
  const [lateNotice] = tickFollowups();
  assert.equal(quiet.active, false);
  assert.equal(lateNotice.quietCue, true, '만료 뒤 처리된 과거 회차도 몸짓을 되살리지 않음');
  assert.equal(panel.state().card?.proposal, null);
});

test('아침·저녁 안내는 조용한 동안 후보를 읽거나 저장하지 않고 해제 뒤 현재 시간대만 살핀다', () => {
  let now = new Date(2026, 10, 22, 18, 59).getTime();
  const clockStart = now - MORNING.warmup;
  const quiet = new QuietMode(() => now, () => now - clockStart);
  const sent: (number | null)[] = [];
  let morningReads = 0;
  const eveningHours: number[] = [];
  const morning = new MorningGuidance({
    settings: () => ({ on: true }), history: () => undefined,
    eligible: () => { morningReads++; return false; },
    save: () => assert.fail('아침 안내를 예약하지 않아야 함'),
    gesture: token => sent.push(token), reportFailure: () => assert.fail('아침 안내 오류'),
  }, 0);
  const evening = new EveningGuidance({
    enabled: () => true, lastSlot: () => undefined, eligible: () => true,
    reserve: slot => { eveningHours.push(slot.hour); return true; },
    settle: () => {},
    gesture: token => { sent.push(token); return true; },
    reportFailure: () => assert.fail('저녁 안내 오류'),
  });
  const tick = () => {
    const frame = { now, elapsed: now - clockStart, idleSeconds: 10, screenAvailable: true, calm: !quiet.blocksOffers, pressed: false };
    evening.step(frame);
    morning.step({ ...frame, calm: frame.calm && !evening.offering });
  };
  quiet.apply(parseQuietCommand('2시간 조용히')!);
  for (const hour of [19, 20]) {
    now = new Date(2026, 10, 22, hour).getTime();
    tick();
  }
  assert.equal(morningReads, 0);
  assert.deepEqual(eveningHours, []);
  assert.deepEqual(sent, []);
  now = new Date(2026, 10, 22, 20, 59).getTime();
  tick();
  assert.deepEqual(sent, [], '만료된 바로 그때도 한꺼번에 열지 않음');
  now += minute;
  tick();
  assert.deepEqual(eveningHours, [21], '현재 시간대만 검사');
  assert.deepEqual(sent, [-1]);
});

test('시계 앞뒤 변경과 잠자기에도 실행 중인 기간은 경과시간으로 판단하고 종료 시각을 답한다', () => {
  let wall = start;
  let elapsed = 0;
  const quiet = new QuietMode(() => wall, () => elapsed);
  const expectedEnd = new Intl.DateTimeFormat('ko-KR', { month: 'long', day: 'numeric', hour: 'numeric',
    minute: '2-digit', second: '2-digit' }).format(start + 30 * minute);
  assert.ok(quiet.apply(startCommand).message.includes(expectedEnd));
  wall += 60 * minute;
  elapsed += 5 * minute;
  quiet.checkpoint();
  assert.equal(quiet.active, true, '시계를 앞당겨도 5분만 지남');
  wall -= 120 * minute;
  elapsed += 5 * minute;
  quiet.checkpoint();
  quiet.suspend();
  wall += 19 * minute;
  elapsed += minute;
  quiet.resume();
  quiet.resume();
  assert.equal(quiet.active, true, '잠자기 19분을 한 번만 포함');
  wall += minute;
  elapsed += minute;
  assert.equal(quiet.active, false, '뒤로 바꾼 시계와 관계없이 30분에 해제');
  assert.equal(quiet.blocksOffers, true);
  quiet.checkpoint();
  elapsed += minute;
  assert.equal(quiet.blocksOffers, false);
});

test('격리 저장소 재시작 뒤 남은 기간을 복구하고 이전 제안은 표시나 거절 횟수에 다시 쓰지 않는다', t => {
  const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-quiet-restart-'));
  let wall = start;
  let elapsed = 0;
  const clock = () => wall;
  let store = new FollowupRepository(directory);
  let service = new FollowupService(store, clock);
  let quiet = new QuietMode(clock, () => elapsed);
  t.after(() => { service.dispose(); rmSync(directory, { recursive: true, force: true }); });
  const restart = () => {
    service.dispose();
    elapsed = 0;
    store = new FollowupRepository(directory);
    service = new FollowupService(store, clock);
    quiet = new QuietMode(clock, () => elapsed);
    quiet.restore(store);
  };
  const item = (id: string, nextReminderAt: number | null): FollowupRecord => ({
    id, kind: 'alarm', title: '합성 일정', dueAt: start - minute, firstProcessedAt: start - minute,
    status: 'active', acknowledgedAt: null, round: 2, notYetCount: nextReminderAt ? 3 : 2,
    nextReminderAt, cardAt: nextReminderAt ? null : start - 1, completedAt: null, undo: null,
    rounds: [0, 1, 2].map(number => ({ number, dueAt: start - minute, processedAt: start - minute,
      acknowledgedAt: null, delivery: 'shown', answer: number < 2 || nextReminderAt ? 'not-yet' : null })),
  });
  const shown = item('shown', null);
  shown.proposal = { shownAt: start - 1, answer: null, answeredAt: null };
  const overdue = item('skip', start + 10 * minute);
  const fresh = item('fresh', start + 30 * minute);
  store.save(shown); store.save(overdue); store.save(fresh);
  quiet.restore(store);
  quiet.apply(startCommand);
  // Rebase the persisted deadline after a wall change while the process still knows elapsed time.
  elapsed += 5 * minute;
  wall += 31 * minute;
  quiet.checkpoint();
  assert.equal(store.readQuiet()?.until, start + 56 * minute);
  // In this first session move the synthetic pending rounds relative to the corrected clock.
  store.save({ ...overdue, nextReminderAt: start + 55 * minute });
  store.save({ ...fresh, nextReminderAt: start + 56 * minute });
  restart();
  assert.equal(quiet.active, true);
  assert.equal(store.readQuiet()?.remaining, 25 * minute);
  assert.equal(quietProposalMuted(store.get(shown)!), true);
  quiet.checkpoint(true);
  wall = start + 57 * minute;
  restart();
  assert.equal(quiet.active, false);
  assert.equal(store.readQuiet(), null, '앱이 꺼진 동안 만료된 기한도 종료 처리');
  const notices = service.tick(dueAt => quiet.suppressesDueCue(dueAt));
  assert.equal(notices.find(notice => notice.id === 'skip')?.quietCue, true);
  assert.equal(notices.find(notice => notice.id === 'fresh')?.quietCue, undefined, '만료 경계의 새 회차는 허용');
  assert.equal(quietProposalMuted(store.get(overdue)!), true);
  assert.equal(quietProposalMuted(store.get(fresh)!), false);
  assert.equal(service.declineProposal(shown), false, '오래된 제안 버튼도 거절을 기록하지 않음');
  assert.equal(service.notYet(shown, 2, minute), true);
  assert.equal(store.get(shown)?.proposal?.answer, null);
  assert.equal(proposalsResting(service.records(), wall, 0), false);
  restart();
  assert.equal(quietProposalMuted(store.get(shown)!), true);
  assert.equal(quietProposalMuted(store.get(overdue)!), true);
  quiet.apply(startCommand);
  elapsed += minute;
  wall += minute;
  assert.match(quiet.apply(endCommand).message, /모드를 끝냈어요/);
  restart();
  assert.equal(quiet.active, false, '수동 해제 뒤에도 저장된 모드는 꺼져 있음');
  assert.equal(quietProposalMuted(store.get(fresh)!), true, '수동 해제 전의 제안 후보도 재시작 때 돌아오지 않음');
});
