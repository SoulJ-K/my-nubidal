import { strict as assert } from 'node:assert';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { AppleCalendarService, type AppleCalendarPort } from '../src/assistant/apple-calendar';
import { timedScheduleRegistration } from '../src/assistant/time-parser';
import { macAppleCalendar } from '../src/main/apple-calendar';
import { ReminderService } from '../src/assistant/reminders';
import { TaskService } from '../src/assistant/tasks';
import { calendarDirective, type CalendarEvent, type CalendarResult, type CalendarTarget } from '../src/shared/apple-calendar';
import { ScheduleRepository } from '../src/storage/schedule-repository';

const home: CalendarTarget = { provider: 'icloud', id: 'c1', sourceId: 's1', name: '시험 일정', source: 'iCloud' };
const other: CalendarTarget = { provider: 'icloud', id: 'c2', sourceId: 's1', name: '두 번째 시험 일정', source: 'iCloud' };
const at = new Date(2026, 10, 21, 10).getTime();
const timed = { kind: 'timed', title: '가상 회의', timeZone: 'Asia/Seoul', at: at + 3_600_000 } satisfies CalendarEvent;
const task = { kind: 'all-day', title: '가상 할 일', date: '2026-11-22' } satisfies CalendarEvent;
const ok = { ok: true, message: '펫 저장' };

function fixture(t: TestContext, waitMs?: number) {
  const dir = mkdtempSync(path.join(tmpdir(), 'jarvis-calendar-test-'));
  const local = new Map<string, CalendarEvent>();
  const saved = new Map<string, CalendarEvent>();
  let listState: unknown[] | 'permission' | 'unavailable' = [home, other];
  let effect: CalendarResult | 'saved-but-lost-response' = 'saved';
  let pause: Promise<void> | undefined;
  const calls: { key: string; event: CalendarEvent; target: CalendarTarget; checkOnly: boolean }[] = [];
  const lists: boolean[] = [];
  const port: AppleCalendarPort = {
    async list(ask) { lists.push(ask); await pause; return listState; },
    async save(delivery, checkOnly) {
      assert.deepEqual(local.get(delivery.key), delivery.event, 'the pet write completes first');
      calls.push({ ...delivery, checkOnly });
      await pause;
      if (saved.has(delivery.key)) return 'saved';
      if (checkOnly) return 'uncertain';
      if (effect === 'saved' || effect === 'saved-but-lost-response') saved.set(delivery.key, delivery.event);
      if (effect === 'saved-but-lost-response') throw new Error('lost reply');
      return effect;
    },
  };
  let service = new AppleCalendarService(dir, { icloud: port }, (key, event) => JSON.stringify(local.get(key)) === JSON.stringify(event), waitMs);
  t.after(() => { service.dispose(); rmSync(dir, { recursive: true, force: true }); });
  const connect = async (index = 0) => {
    const choices = await service.connect('icloud');
    assert.ok('token' in choices);
    assert.equal(await service.select(choices.token, index, true), true);
    return choices;
  };
  return {
    dir, local, saved, calls, lists, connect,
    get service() { return service; },
    restart() { service.dispose(); service = new AppleCalendarService(dir, { icloud: port }, (key, event) =>
      JSON.stringify(local.get(key)) === JSON.stringify(event), waitMs); },
    pause() {
      let resume!: () => void;
      pause = new Promise<void>(resolve => { resume = resolve; });
      return () => { pause = undefined; resume(); };
    },
    setEffect(value: typeof effect) { effect = value; },
    setList(value: typeof listState) { listState = value; },
    timed(key: string) { return service.saveTimed(key, timed, service.selection(), () => { local.set(key, timed); return ok; }); },
    offer(key: string) { local.set(key, task); return service.offerTask(key, task, service.selection()); },
  };
}

test('connection requires selecting an eligible item, does not list at startup, and requires a fresh confirmation after reconnecting', async t => {
  const f = fixture(t);
  assert.deepEqual(f.service.state(), { providers: ['icloud'], target: null, pending: [] });
  assert.equal(existsSync(path.join(f.dir, 'assistant/apple-calendar.sqlite3')), false);
  assert.deepEqual(f.lists, []);
  await f.timed('unconnected');
  assert.equal(f.calls.length, 0);
  f.setList('permission');
  assert.ok('message' in await f.service.connect('icloud'));
  f.setList([home, other]);
  await f.connect();
  const choices = await f.service.connect('icloud');
  assert.ok('token' in choices);
  assert.equal(await f.service.select(choices.token, -1, true), false);
  f.service.doneChoosing();
  assert.equal(await f.service.select(choices.token, 1, true), false);
  assert.equal(f.service.state().target, null);
  await f.timed('reconnect-cancelled');
  const resume = f.pause();
  const inFlight = f.service.connect('icloud');
  f.service.closePrompt(); resume();
  assert.ok('message' in await inFlight);
  f.restart();
  assert.equal(f.service.state().target, null);
  await f.connect();
  f.restart();
  assert.deepEqual(f.service.state().target, { name: home.name, source: home.source, provider: 'icloud' });
  assert.equal(f.calls.length, 0);
});

test('selection is rejected when access or the exact calendar changes during selection', async t => {
  const f = fixture(t);
  const result = await f.service.connect('icloud');
  assert.ok('token' in result);
  f.setList([{ ...home, sourceId: 'new-source' }]);
  assert.equal(await f.service.select(result.token, 0, true), false);
  assert.equal(f.service.state().target, null);
  f.setList('permission');
  assert.equal(await f.service.select(result.token, 0, true), false);
  f.setList([home]);
  const resume = f.pause();
  const selecting = f.service.select(result.token, 0, true);
  f.service.doneChoosing(); resume();
  assert.equal(await selecting, false);
});

test('timed delivery writes the pet first and makes one attempt across repeated confirms and restarts', async t => {
  const f = fixture(t);
  await f.connect();
  const resume = f.pause();
  const first = f.timed('first'), second = f.timed('first');
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].target.id, home.id);
  assert.equal(f.calls[0].checkOnly, false);
  assert.equal(f.service.disconnect(), false);
  resume();
  assert.match((await first).message, /캘린더에도 추가/);
  await second;
  f.restart();
  await f.timed('first');
  assert.equal(f.saved.size, 1);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.service.state().pending, []);
});

test('a failed or interrupted pet write cannot authorize a calendar write', async t => {
  const f = fixture(t);
  await f.connect();
  const failed = await f.service.saveTimed('bad', timed, f.service.selection(), () => ({ ok: false, message: '펫 저장 실패' }));
  assert.equal(failed.ok, false);
  assert.deepEqual(f.service.state().pending, []);
  await assert.rejects(f.service.saveTimed('crash', timed, f.service.selection(), () => { throw new Error('before pet write'); }));
  f.restart();
  await f.service.retry('crash');
  assert.equal(f.calls.length, 0);
  assert.deepEqual(f.service.state().pending, []);
});

test('permission loss and calendar disappearance keep a retry tied to the original source and calendar', async t => {
  const f = fixture(t);
  await f.connect();
  f.setEffect('permission');
  assert.equal((await f.timed('recover')).calendarIssue, true);
  assert.equal(f.service.state().pending[0].uncertain, false);
  f.restart();
  f.setEffect('missing');
  assert.equal((await f.service.retry('recover')).calendarIssue, true);
  assert.equal(f.service.selection(), null);
  f.setEffect('saved');
  await f.timed('missing-not-restored');
  assert.equal(f.saved.size, 0);
  await f.connect(1);
  const oldCalls = f.calls.length;
  assert.equal((await f.service.retry('recover')).calendarIssue, true);
  assert.equal(f.calls.length, oldCalls);
  await f.connect();
  f.setEffect('saved');
  assert.equal((await f.service.retry('recover')).calendarIssue, undefined);
  assert.equal(f.saved.size, 1);
  assert.equal(f.service.state().pending.length, 0);
});

test('an indeterminate write uses lookup only after restart, even when a marker cannot be found', async t => {
  const f = fixture(t);
  await f.connect();
  f.setEffect('saved-but-lost-response');
  await f.timed('lost');
  assert.equal(f.service.state().pending[0].uncertain, true);
  f.restart();
  await f.service.retry('lost');
  assert.deepEqual(f.calls.map(c => c.checkOnly), [false, true]);
  assert.equal(f.saved.size, 1);
  f.setEffect('uncertain');
  await f.timed('unknown');
  f.restart();
  assert.equal((await f.service.retry('unknown')).calendarIssue, true);
  assert.equal((await f.service.retry('unknown')).calendarIssue, true);
  assert.deepEqual(f.calls.slice(-3).map(c => c.checkOnly), [false, true, true]);
  assert.equal(f.saved.has('unknown'), false);
  f.service.forget('unknown');
  assert.equal(f.service.state().pending.length, 0);
});

test('date-only offer adds the chosen civil day only after yes, and stale, refused, and closed offers stay local', async t => {
  const f = fixture(t);
  assert.equal(f.offer('no-target'), undefined);
  await f.connect();
  const accept = f.offer('all-day')!.calendarOffer!;
  const decline = f.offer('decline')!.calendarOffer!;
  await f.service.answer(accept, true);
  await f.service.answer(decline, false);
  const closed = f.offer('closed')!.calendarOffer!;
  f.service.closePrompt();
  await f.service.answer(closed, true);
  assert.equal(f.calls.length, 0);
  const yes = f.offer('yes')!.calendarOffer!;
  await Promise.all([f.service.answer(yes, true), f.service.answer(yes, true)]);
  assert.deepEqual(f.saved.get('yes'), task);
  assert.equal(f.calls.length, 1);
});

test('changed pet rows and disconnected pending requests never send later', async t => {
  const f = fixture(t);
  await f.connect();
  f.setEffect('retry');
  await f.timed('changed');
  f.local.set('changed', { ...timed, title: '바뀐 가상 회의' });
  await f.service.retry('changed');
  await f.timed('discard');
  f.service.disconnect();
  await f.connect();
  await f.service.retry('discard');
  assert.deepEqual(f.calls.map(c => c.key), ['changed', 'discard']);
  assert.equal(f.service.state().pending.length, 0);
});

test('spoken exclusion survives real schedule choices, time replacement and a follow-up, and leaves the next request eligible', t => {
  const f = fixture(t);
  const service = new ReminderService(new ScheduleRepository(f.dir), () => at, undefined, () => {}, { child: () => true });
  t.after(() => service.dispose());
  for (const input of ['내일 오후 세 시 도서관에서 책 빌리기. 캘린더는 필요 없어요.',
    '모레 19:00 물 주기, 캘린더는 필요 없어', '내일 14:00 면담;캘린더는 필요 없습니다']) {
    assert.equal(calendarDirective(input).excluded, true);
    assert.equal(calendarDirective(input).text.includes('캘린더'), false);
  }
  const ambiguous = service.preview('choose', '내일 3시 가상 회의 캘린더는 필요 없어');
  assert.ok(!ambiguous.ok && ambiguous.clarification);
  const selected = service.preview('choose2', ambiguous.clarification.choices[1].input);
  assert.ok(selected.ok);
  assert.equal(service.pendingCalendarDraft('choose2'), undefined);
  assert.equal(service.confirm('choose2').ok, true);
  assert.equal(service.oneTimeRecord('choose2')?.content, '가상 회의');
  const filled = service.preview('day', '내일 책 반납 알려 줘 캘린더는 필요 없어');
  assert.ok(filled.ok && filled.filledTime);
  const edited = service.preview('edit', `${filled.filledTime.before} 18:00 ${filled.filledTime.after}`);
  assert.ok(edited.ok && edited.calendarExcluded);
  const question = service.preview('q', '회의 끝나면 물 알려 줘 캘린더는 필요 없어');
  assert.ok(!question.ok && question.asksEndTime);
  const joined = service.preview('q2', '오후 4시');
  assert.ok(joined.ok && joined.calendarExcluded && joined.joined?.endsWith('캘린더는 필요 없어'));
  assert.ok(service.preview('next', '내일 오후 4시 가상 점검').ok);
  assert.equal(service.pendingCalendarDraft('next')?.content, '가상 점검');
  assert.ok(service.preview('repeat', '매일 오전 9시 약 알람').ok);
  assert.equal(service.pendingCalendarDraft('repeat'), undefined);
});

test('TaskService exposes a durable new row to the calendar workflow, never an edit', t => {
  const f = fixture(t);
  const tasks = new TaskService(f.dir, () => at);
  t.after(() => tasks.dispose());
  const { text, excluded } = calendarDirective('내일 종이 접기 추가해 줘. 캘린더는 필요 없어');
  assert.equal(excluded, true);
  const draft = tasks.ask(text);
  assert.ok(draft?.kind === 'confirm');
  const saved = tasks.confirm(draft.token).created;
  assert.ok(saved);
  assert.deepEqual(tasks.record(saved.id), saved);
  assert.equal(saved.text, '종이 접기');
  const move = tasks.prepare(saved.id, 'move', '2026-11-23');
  assert.ok(move.kind === 'confirm');
  assert.equal(tasks.confirm(move.token).created, undefined);
});

test('confirm uses the previewed destination ID and selection version, including an unconnected preview', async t => {
  const f = fixture(t);
  const noTarget = f.service.selection();
  await f.connect();
  const beforeChange = f.service.selection();
  let petWrites = 0;
  const savePet = () => { petWrites++; return ok; };
  assert.equal((await f.service.saveTimed('new-target', timed, noTarget, savePet)).calendarReconfirm, true);
  await f.connect(0);
  assert.equal((await f.service.saveTimed('same-id-new-version', timed, beforeChange, savePet)).calendarReconfirm, true);
  const beforeReplace = f.service.selection();
  const offer = f.service.offerTask('offered', task, beforeReplace);
  assert.ok(offer?.calendarOffer);
  await f.connect(1);
  assert.equal((await f.service.saveTimed('changed-id', timed, beforeReplace, savePet)).calendarReconfirm, true);
  assert.match((await f.service.answer(offer.calendarOffer, true)).message, /바뀌었으니/);
  assert.equal(f.service.offerTask('stale-task', task, beforeReplace), undefined);
  assert.equal(petWrites, 0);
  assert.equal(f.calls.length, 0);
});

test('equal account and calendar labels are ambiguous, and selection requires explicit user confirmation', async t => {
  const f = fixture(t);
  const lookalike = { ...home, id: 'other-calendar', sourceId: 'other-account' };
  f.setList([lookalike, home]);
  const duplicate = await f.service.connect('icloud');
  assert.ok('message' in duplicate);
  assert.match(duplicate.message, /구분할 수 없어요/);
  f.setList([lookalike, home, other]);
  const eligible = await f.service.connect('icloud');
  assert.ok('calendars' in eligible);
  assert.deepEqual(eligible.calendars, [{ name: other.name, source: other.source }]);
  assert.equal(await f.service.select(eligible.token, 0, false), false);
  assert.equal(await f.service.select(eligible.token, 0, 'true'), false);
  assert.equal(f.service.selection(), null);
  await f.timed('not-confirmed');
  assert.equal(f.calls.length, 0);
  f.setList([{ ...other, id: 'replaced' }]);
  assert.equal(await f.service.select(eligible.token, 0, true), false);
  f.setList([{ ...other, source: 'renamed' }]);
  assert.equal(await f.service.select(eligible.token, 0, true), false);
  f.setList([lookalike, home, other]);
  assert.equal(await f.service.select(eligible.token, 0, true), true);
  await f.timed('confirmed');
  assert.equal(f.calls[0].target.id, other.id);
  assert.equal(f.calls[0].target.sourceId, other.sourceId);
  f.setEffect('unconfirmed');
  const reply = await f.timed('lost-confirmation');
  assert.match(reply.message, /다시 골라/);
  assert.equal(f.service.selection(), null);
  assert.equal(f.saved.size, 1);
});

test('legacy settings and pending requests without user confirmation cannot send', async t => {
  const f = fixture(t);
  await f.connect();
  f.service.dispose();
  const oldTarget = { ...home, verifiedICloud: true, version: 'old-version' };
  const db = new DatabaseSync(path.join(f.dir, 'assistant/apple-calendar.sqlite3'));
  db.prepare('UPDATE connection SET target=?').run(JSON.stringify(oldTarget));
  db.prepare("INSERT INTO deliveries VALUES (?, ?, 'ready')").run('old-ready', JSON.stringify({ target: oldTarget, event: timed }));
  db.close();
  f.restart();
  assert.deepEqual(f.service.state(), { providers: ['icloud'], target: null, pending: [] });
  await f.service.retry('old-ready');
  await f.timed('before-new-confirmation');
  await f.connect();
  await f.service.retry('old-ready');
  assert.equal(f.calls.length, 0);
});

test('UI time limit does not release a late native operation or allow a second attempt', async t => {
  const f = fixture(t, 5);
  await f.connect();
  const resume = f.pause();
  const response = await f.timed('slow');
  assert.match(response.message, /아직 저장을 처리/);
  assert.equal(f.service.disconnect(), false);
  assert.match((await f.service.connect('icloud') as { message: string }).message, /아직 저장을 처리/);
  assert.equal(f.service.selection()?.id, home.id);
  assert.match((await f.service.retry('slow')).message, /아직 저장을 처리/);
  assert.match((await f.timed('while-slow')).message, /아직 저장을 처리/);
  assert.equal(f.calls.length, 1);
  resume();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(f.saved.size, 1);
  assert.deepEqual(f.service.state().pending.map(item => item.key), ['while-slow']);
  assert.match((await f.service.retry('slow')).message, /추가했어요/);
  await f.connect(1);
  assert.equal(f.service.disconnect(), true);
});

test('a late positive pre-dispatch failure becomes safely retryable after actual completion', async t => {
  const f = fixture(t, 5);
  await f.connect();
  f.setEffect('retry');
  const resume = f.pause();
  assert.match((await f.timed('late-retry')).message, /아직 저장을 처리/);
  assert.equal(f.service.state().pending[0].uncertain, true);
  resume();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(f.service.state().pending[0].uncertain, false);
  f.setEffect('saved');
  await f.service.retry('late-retry');
  assert.deepEqual(f.calls.map(call => call.checkOnly), [false, false]);
  assert.equal(f.saved.size, 1);
});

test('native adapter distinguishes a failure before dispatch from a completed command with unknown result', async () => {
  const delivery = { key: 'schedule-adapter', target: { ...home, confirmedByUser: true as const }, event: timed };
  const noAddon = macAppleCalendar(() => { throw new Error('module unavailable'); });
  assert.equal(await noAddon.save(delivery, false), 'retry');
  const noDispatch = macAppleCalendar(() => ({ appleCalendar() { throw new Error('dispatch setup failed'); } }));
  assert.equal(await noDispatch.save(delivery, false), 'retry');
  const indeterminate = macAppleCalendar(() => ({ appleCalendar(_request, callback) { callback('invalid'); } }));
  assert.equal(await indeterminate.save(delivery, false), 'uncertain');
  const blocked = macAppleCalendar(() => ({ appleCalendar(_request, callback) { callback('"unconfirmed"'); } }));
  assert.equal(await blocked.save(delivery, false), 'unconfirmed');
});

test('edge exclusions in front or behind are removed, and ambiguous instructions inhibit calendar writes', t => {
  const f = fixture(t);
  const service = new ReminderService(new ScheduleRepository(f.dir), () => at, undefined, () => {});
  t.after(() => service.dispose());
  for (const sentence of [
    '캘린더는 필요 없어요. 내일 오후 3시 가상 회의 일정 추가해 줘',
    '캘린더는 필요 없어 내일 오후 3시 가상 회의 일정 추가해 줘',
    '내일 오후 3시 가상 회의 일정 추가해 줘, 캘린더는 필요 없습니다.',
  ]) {
    const { text, excluded } = calendarDirective(sentence);
    assert.equal(excluded, true);
    assert.equal(timedScheduleRegistration(text), '내일 오후 3시 가상 회의');
    const result = service.preview('lead', sentence);
    assert.ok(result.ok && result.calendarExcluded);
    assert.equal(result.draft.content, '가상 회의');
    assert.equal(service.pendingCalendarDraft('lead'), undefined);
  }
  for (const sentence of [
    '내일 오후 3시 가상 회의 캘린더는 필요 없지는 않아',
    '내일 오후 3시 가상 회의 캘린더에 넣을지 모르겠어',
    '내일 오후 3시 캘린더에서 빼도 될까',
  ]) assert.equal(calendarDirective(sentence).excluded, true);
  assert.equal(calendarDirective('내일 오후 3시 캘린더 디자인 회의').excluded, false);
  assert.equal(timedScheduleRegistration('오늘 세탁 추가해 줘'), null);
  assert.equal(timedScheduleRegistration('내일 회의 일정 추가해 줘'), null);
  assert.ok(service.preview('no-exclude', '내일 오후 3시 가상 회의 일정 추가해 줘').ok);
  assert.equal(service.pendingCalendarDraft('no-exclude')?.content, '가상 회의');
});

test('an earlier explicit iCloud confirmation remains bound to its original identifiers after upgrade', async t => {
  const f = fixture(t);
  await f.connect();
  f.service.dispose();
  const { provider: _provider, ...original } = home;
  const oldTarget = { ...original, confirmedICloudByUser: true, version: 'explicit-old-version' };
  const db = new DatabaseSync(path.join(f.dir, 'assistant/apple-calendar.sqlite3'));
  db.prepare('UPDATE connection SET target=?').run(JSON.stringify(oldTarget));
  db.close();
  f.restart();
  const selected = f.service.selection();
  assert.equal(selected?.provider, 'icloud');
  assert.equal(selected?.id, home.id);
  assert.equal(selected?.sourceId, home.sourceId);
  await f.timed('same-approved-icloud');
  assert.equal(f.calls.length, 1);
  assert.equal('confirmedByUser' in f.calls[0].target && f.calls[0].target.confirmedByUser, true);
});

test('calendar introduction waits for childhood and is recorded once even when the window is closed', t => {
  const f = fixture(t);
  assert.equal(f.service.claimIntroduction(false), false);
  assert.equal(f.service.claimIntroduction(true), true);
  f.service.closePrompt();
  f.restart();
  assert.equal(f.service.claimIntroduction(true), false);
  assert.deepEqual(f.lists, []);
});

test('a manual calendar selection skips future introductions and preserves the chosen identity', async t => {
  const f = fixture(t);
  await f.connect();
  f.restart();
  const original = f.service.selection();
  assert.ok(original);
  assert.equal(f.service.claimIntroduction(true), false);
  assert.deepEqual(f.service.selection(), original);
  assert.equal(f.service.disconnect(), true);
  f.restart();
  assert.equal(f.service.claimIntroduction(true), false);
});

test('after declining the calendar notice, manual connection and timed and all-day delivery remain usable', async t => {
  const f = fixture(t);
  assert.equal(f.service.claimIntroduction(true), true);
  f.restart();
  assert.equal(f.service.claimIntroduction(true), false);
  await f.connect();
  assert.equal((await f.timed('after-manual')).ok, true);
  const offer = f.offer('after-manual-day');
  assert.ok(offer?.calendarOffer);
  assert.equal(f.calls.length, 1);
  await f.service.answer(offer.calendarOffer, true);
  assert.equal(f.calls.length, 2);
});

test('an older disconnected installation with delivery history skips the calendar introduction', async t => {
  const f = fixture(t);
  await f.connect();
  await f.timed('historical-calendar');
  assert.equal(f.service.disconnect(), true);
  f.service.dispose();
  const db = new DatabaseSync(path.join(f.dir, 'assistant/apple-calendar.sqlite3'));
  db.exec('DROP TABLE introduction');
  db.close();
  f.restart();
  assert.equal(f.service.selection(), null);
  assert.equal(f.service.claimIntroduction(true), false);
});
