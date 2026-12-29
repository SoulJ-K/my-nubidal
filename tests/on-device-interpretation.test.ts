import { TimerRepository } from '../src/storage/timer-repository';
import { ScheduleRepository } from '../src/storage/schedule-repository';
import { TimerService } from '../src/assistant/timer';
import { ReminderService } from '../src/assistant/reminders';
import { AppleCalendarService } from '../src/assistant/apple-calendar';
import type { CalendarTarget } from '../src/shared/apple-calendar';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { eligibleForAI, OnDeviceInterpretation, validateAIProposal, type AIProviderReply } from '../src/assistant/on-device-interpretation';
import { parseSchedule } from '../src/assistant/time-parser';

const ok = (kind: 'schedule' | 'timer', normalized: string): AIProviderReply =>
  ({ status: 'ok', kind, normalized, ask: '' });
const now = new Date(2026, 10, 21, 10).getTime();

test('a recognized rule remains conclusive and an unknown date alias cannot turn into today', () => {
  assert.equal(parseSchedule('one', '내일 오후 3시 책 반납 리마인더', now, { child: true }).ok, true);
  for (const input of ['핸드폰으로 7시에 알려줘', '7시에 문자로 알려줘', '내일 오후 99시 알려줘', '낼 오후 99시에 알람', '회의 끝나면 알려줘',
    '오늘 저녁 알려줘', '오후 9시 알람 취소해', '다음 달 30일 오후 3시 알려줘']) {
    const result = parseSchedule('one', input, now, { child: true });
    assert.equal(result.ok, false, input);
    if (!result.ok) assert.equal(result.unrecognized, undefined, input);
  }
  const flower = parseSchedule('flower', '모레 오전 8시 화분에 물 주기 알려줘', now, { child: true });
  assert(flower.ok && flower.draft.content === '화분에 물 주기');
  for (const child of [false, true]) {
    const sand = parseSchedule('sand', '내일 오후 3시 모래 사기 리마인더', now, { child });
    assert(sand.ok && sand.draft.content === '모래 사기' && sand.draft.localDateTime === '2026-11-22 15:00');
  }
  const unreadWeek = parseSchedule('week', '다담주 월요일 오후 3시 책 반납 리마인더', now, { child: true });
  assert(!unreadWeek.ok && unreadWeek.unrecognized);
  const unknown = parseSchedule('one', '낼 오후 3시 책 반납하라고 해', now, { child: true });
  assert(!unknown.ok && unknown.unrecognized);
  const baby = parseSchedule('one', '낼 오후 3시 책 반납하라고 해', now);
  assert(!baby.ok && !baby.unrecognized);
});

test('the provider receives no sensitive, out-of-scope, editing or multiple requests', async () => {
  let enabled = false;
  const seen: string[] = [];
  const ai = new OnDeviceInterpretation({
    available: async () => true,
    interpret: async text => { seen.push(text); return ok('timer', '라면 3분 타이머'); },
  }, () => enabled, () => {});
  assert.equal(await ai.propose('라면 3분만 재줘'), null);
  enabled = true;
  for (const input of ['핸드폰으로 7시에 알려줘', '7시 알림 수정해 줘', '7시에 비밀 번호 확인해 줘',
    '주민등록번호 확인', '１２３４５６-１２３４５６７', '라면 3분\n물 3분', '라면 3분. 물 3분', '라면 3분 그리고 달걀 5분',
    '캘린더에 테스트 넣어줘', '메일로 3분 있다 알려줘', '라면 3분 재지 마', '라면 3분 재지마세요',
    '문 열지 말아 줘', '문 열지 말아줘', '전등 켜지 말라고 해', '전등 켜지 말아요', '알리지 않도록 해', '문 안 열어 줘']) {
    assert.equal(eligibleForAI(input.normalize('NFKC')), false, input);
    assert.equal(await ai.propose(input), null, input);
  }
  assert.deepEqual(seen, []);
  assert.equal(eligibleForAI('낼 오전 11시에 세탁물 챙기기 잊지 않게 해 줘'), true);
  assert.deepEqual(await ai.propose('라면 3분만 재줘'), {
    kind: 'timer', text: '라면 3분 타이머', timer: { durationMs: 180000, title: '라면' },
  });
  assert.deepEqual(seen, ['라면 3분만 재줘']);
  assert(validateAIProposal('컵라면 3분만 재줘', ok('timer', '컵라면 3분 타이머')));
});

test('an ambiguous alternating request can reach AI without becoming a timer', async () => {
  const seen: string[] = [];
  const ai = new OnDeviceInterpretation({
    available: async () => true,
    interpret: async text => { seen.push(text); return ok('timer', '운동 20분 타이머'); },
  }, () => true, () => {});
  assert.equal(await ai.propose('격주 운동 20분'), null);
  assert.deepEqual(seen, ['격주 운동 20분']);
});

test('safe normalization preserves date, amount and unit and removes invented 오전·오후', () => {
  const result = validateAIProposal('낼 7시에 약 챙기라고 해', ok('schedule', '내일 오후 7시 약 챙기기 리마인더'));
  assert(result?.kind === 'schedule');
  assert.equal(result.text, '내일 7시 약 챙기기 리마인더');
  const preview = parseSchedule('one', result.text, now, { child: true });
  assert(!preview.ok && preview.clarification?.choices.length === 2);
  assert(validateAIProposal('낼 오후 7시에 약 챙기라고 해', ok('schedule', '내일 오후 7시 약 챙기기 리마인더')));
  for (const [input, kind, normalized] of [
    ['핸드폰으로 7시에 알려줘', 'timer', '7분 타이머'],
    ['7시에 약 챙기라고 해', 'timer', '7분 타이머'],
    ['물 7분 재줘', 'timer', '물 7초 타이머'],
    ['물 7분 재줘', 'timer', '물 8분 타이머'],
    ['차 우리는 동안 2분만 세어 줘', 'timer', '라면 2분 타이머'],
    ['낼 아침 7시 반에 깨워 줘', 'schedule', '내일 아침 7시 반 깨워주기 리마인더'],
    ['낼 오후 3시에 책 반납하라고 해', 'schedule', '내일 오후 3시 약 먹기 리마인더'],
    ['3분 라면', 'schedule', '3분 뒤 라면 리마인더'],
    ['낼 7시에 약 8시에 병원 알려줘', 'schedule', '내일 7시에 약 8시에 병원 리마인더'],
    ['15분 있다 차 확인하라고 해', 'timer', '차 15분 타이머'],
    ['우유 1시간 재줘', 'timer', '우유 60분 타이머'],
    ['낼 7시 약 챙기기', 'schedule', '오늘 7시 약 챙기기 리마인더'],
    ['낼 7시 약 챙기기', 'schedule', '7시 약 챙기기 리마인더'],
    ['낼 7시 약 챙기기', 'schedule', '내일 7시 약 30분 뒤 챙기기 리마인더'],
    ['낼 오후 7시 약 챙기기', 'schedule', '내일 오전 7시 약 챙기기 리마인더'],
    ['오늘 밤 9시 약 챙기기', 'schedule', '오늘 오후 9시 약 챙기기 리마인더'],
    ['다담주 화요일 9시 약 챙기기', 'schedule', '다다음 주 수요일 9시 약 챙기기 리마인더'],
    ['물 7분 재줘', 'timer', '비밀번호 7분 타이머'],
    ['물 7분 재줘', 'timer', '7분 타이머. 다시 7분 타이머'],
    ['낼 7시 약 챙기기', 'schedule', '내일 7시 약 챙기기 타이머 리마인더'],
    ['낼 오후 3시에 비가 오면 창문 닫으라고 해', 'schedule', '내일 오후 3시 창문 닫기 리마인더'],
    ['낼 오후 3시에 파란 상자만 가져오라고 해', 'schedule', '내일 오후 3시 상자 가져오기 리마인더'],
    ['격주 금요일 오후 3시에 책 반납하라고 해', 'schedule', '금요일 오후 3시 책 반납 리마인더'],
  ] as const) assert.equal(validateAIProposal(input, ok(kind, normalized)), null, input);
});

test('a contextual proposal must copy the request, including its time and qualifiers, from the original', () => {
  const input = '오늘은 외근이고 내일 오전 8시에 서류 챙기라고 알려줘';
  const result = (source: string, normalized: string) =>
    validateAIProposal(source, { status: 'ok', kind: 'contextual-schedule', normalized, ask: '' });
  const proposal = result(input, '내일 오전 8시에 서류 챙기라고 알려줘');
  assert.ok(proposal?.kind === 'schedule');
  assert.deepEqual(validateAIProposal(input, ok('schedule', '내일 오전 8시에 서류 챙기라고 알려줘')), proposal);
  const preview = parseSchedule('context', proposal.text, now, { child: true });
  assert.ok(preview.ok);
  assert.equal(preview.draft.localDateTime, '2026-11-22 08:00');
  assert.equal(preview.draft.content, '서류 챙기라고');
  assert.equal(result(input, '내일 오후 8시에 서류 챙기라고 알려줘'), null);
  assert.equal(result(input, '내일 오전 8시에 우산 챙기라고 알려줘'), null);
  assert.equal(result(input, '오전 8시에 서류 챙기라고 알려줘'), null);
  assert.equal(result('내일 7시에 약 8시에 병원 알려줘', '8시에 병원 알려줘'), null);
  assert.equal(result('주말 빼고 운동해야 해. 오전 9시에 알려줘', '오전 9시에 알려줘'), null);
  assert.equal(result('오늘 오후 8시 알람. 내일 오전 9시에 알려줘', '내일 오전 9시에 알려줘'), null);
});

test('unavailable, filtered, thrown errors and a timed-out reply preserve the existing rule result', async () => {
  const events: string[] = [];
  for (const status of ['unavailable', 'filtered', 'error', 'late'] as const) {
    const ai = new OnDeviceInterpretation({ available: async () => false, interpret: async (_text, signal) => {
      if (status === 'error') throw new Error('synthetic private request text');
      if (status !== 'late') return { status };
      await delay(50);
      assert(signal.aborted);
      return ok('timer', '라면 3분 타이머');
    } }, () => true, code => events.push(code), 10);
    assert.equal(await ai.propose('라면 3분만 재줘'), null);
  }
  assert.deepEqual(events, ['interpretation_ai_unavailable', 'interpretation_ai_filtered', 'interpretation_ai_error', 'interpretation_ai_timeout']);
});

test('closing or switching off discards a pending result, even if the provider ignores cancellation', async () => {
  let enabled = true;
  const events: string[] = [];
  const ai = new OnDeviceInterpretation({ available: async () => true, interpret: async () => {
    await delay(25);
    return ok('timer', '라면 3분 타이머');
  } }, () => enabled, code => events.push(code));
  const closing = ai.propose('라면 3분만 재줘');
  ai.cancel();
  assert.equal(await closing, null);
  const switching = ai.propose('라면 3분만 재줘');
  enabled = false;
  assert.equal(await switching, null);
  assert.deepEqual(events, []);
});

test('prompt handlers keep AI schedule and timer drafts out of storage until confirmation', async t => {
  // Mock only the window and IPC boundary. All parsers and both SQLite stores below are real.
  class WindowStandIn extends EventEmitter {
    visible = true;
    webContents = Object.assign(new EventEmitter(), {
      mainFrame: { url: '' },
      send: () => {},
      setWindowOpenHandler: () => {},
      session: { setPermissionRequestHandler: () => {}, setPermissionCheckHandler: () => {} },
    });
    isVisible() { return this.visible; }
    isMinimized() { return false; }
    isDestroyed() { return false; }
    setContentProtection() {}
    async loadFile(file: string) { this.webContents.mainFrame.url = pathToFileURL(file).href; }
    destroy() {}
  }
  type Handler = (event: { sender: unknown; senderFrame: { url: string } }, ...args: unknown[]) => any;
  const handlers = new Map<string, Handler>();
  const electron = {
    BrowserWindow: WindowStandIn,
    ipcMain: {
      handle: (channel: string, callback: Handler) => handlers.set(channel, callback),
      removeHandler: (channel: string) => handlers.delete(channel),
    },
  };
  const moduleLoader = require('node:module') as { _load: (name: string, ...args: unknown[]) => unknown };
  const load = moduleLoader._load;
  let createPromptWindows: typeof import('../src/main/prompt-window').createPromptWindows;
  try {
    moduleLoader._load = (name, ...args) => name === 'electron' ? electron : load(name, ...args);
    ({ createPromptWindows } = require('../src/main/prompt-window'));
  } finally { moduleLoader._load = load; }

  let child = false, enabled = true, modelCalls = 0;
  const storeDir = mkdtempSync(join(tmpdir(), 'jarvis-d095-prompt-'));
  const timers = new TimerService(new TimerRepository(storeDir), { wall: () => now, monotonic: () => 0 }, () => {}, () => {});
  let scheduleNow = now;
  const schedules = new ReminderService(new ScheduleRepository(storeDir), () => scheduleNow, undefined, () => {}, { child: () => child });
  const target: CalendarTarget = { provider: 'icloud', id: 'test', sourceId: 'test-account', name: '시험 캘린더', source: 'iCloud' };
  let calendarWrites = 0;
  const calendar = new AppleCalendarService(storeDir, { icloud: {
    list: async () => [target],
    save: async () => { calendarWrites++; return 'saved'; },
  } }, (key, event) => event.kind === 'timed' && schedules.records().some(row =>
    `schedule-${row.id}` === key && row.dueAt === event.at && row.content === event.title));
  const choices = await calendar.connect('icloud');
  assert.ok('token' in choices);
  assert.equal(await calendar.select(choices.token, 0, true), true);
  const unsupported = new AppleCalendarService(storeDir, {}, () => false);
  try {
    assert.equal(unsupported.selection()?.name, target.name);
    assert.equal(unsupported.writableSelection(), null);
  } finally { unsupported.dispose(); }
  t.after(() => { calendar.dispose(); timers.dispose(); schedules.dispose(); rmSync(storeDir, { recursive: true, force: true }); });
  const interpreter = new OnDeviceInterpretation({
    available: async () => true,
    interpret: async text => {
      modelCalls++;
      if (text.startsWith('오늘은 외근이고')) return {
        status: 'ok', kind: 'contextual-schedule', normalized: '내일 오전 8시에 서류 챙기라고 알려줘', ask: '',
      };
      return text.startsWith('라면') ? ok('timer', '라면 3분 타이머') : ok('schedule', '내일 오후 3시 책 반납 리마인더');
    },
  }, () => enabled, () => {});
  const windows = await createPromptWindows(timers, false, schedules, undefined, {
    card: new WindowStandIn() as unknown as import('electron').BrowserWindow,
    cardPage: '/fixture-result-card.html',
    api: {
      read: async () => ({ stage: 'baby', items: [], card: null }),
      action: async () => ({ ok: false, message: '' }),
      submitTimer: async (id, text, menu) => timers.submit(id, text, { menu }),
      editPreview: async () => null, applyEdit: async () => ({ ok: false, message: '' }),
      snack: async () => ({ ok: false, message: '' }),
    },
    ai: {
      interpreter,
      toggle: on => { enabled = on; return { ok: true, message: 'fixture' }; },
    },
    appleCalendar: { service: calendar, available: () => true, child: () => child },
  });
  t.after(() => windows.dispose());
  const sender = windows.prompt.webContents;
  const invoke = async (channel: string, ...args: unknown[]) => handlers.get(channel)!({ sender, senderFrame: sender.mainFrame }, ...args);

  assert.equal((await invoke('timer:submit', 'baby', '라면 3분만 재줘')).preview, undefined);
  child = true;
  for (const [channel, id, text] of [
    ['timer:submit', 'phone', '핸드폰으로 7시에 알려줘'],
    ['timer:submit', 'negative-timer', '라면 3분 재지 마'],
    ['timer:submit', 'negative-action', '문 열지 말아 줘'],
    ['schedule:preview', 'negative-schedule', '낼 오후 3시에 창문 열지 말아 줘'],
    ['schedule:preview', 'sandbox-title', '내일 오후 3시 모래 사기 리마인더'],
    ['schedule:preview', 'invalid', '내일 25시에 알람'],
    ['schedule:preview', 'rule', '내일 오후 3시 책 반납 알려줘'],
    ['schedule:preview', 'clarify', '내일 3시 책 반납 알려줘'],
  ]) await invoke(channel, id, text);
  assert.equal(modelCalls, 0);

  const monthly = '매월 31일 오후 6시 화분 정리 알려줘';
  assert.equal((await invoke('schedule:preview', 'monthly', monthly)).shortMonthDay, 31);
  assert.equal((await invoke('schedule:confirm', 'monthly', false)).ok, false);
  assert.equal((await invoke('schedule:short-month', 'different', 'skip')).ok, false);
  const selectedMonth = await invoke('schedule:short-month', 'monthly', 'last-day');
  assert.equal(selectedMonth.draft.recurrence.shortMonth, 'last-day');
  scheduleNow = selectedMonth.draft.dueAt;
  const renewed = await invoke('schedule:confirm', 'monthly', false);
  assert.equal(renewed.ok, false);
  assert.equal(renewed.renewedDraft.localDateTime, '2026-12-31 18:00');
  scheduleNow = now;
  assert.equal(schedules.records().length, 0);
  await invoke('schedule:discard');
  assert.equal((await invoke('schedule:confirm', 'monthly', false)).ok, false);
  assert.equal((await invoke('schedule:short-month', 'monthly', 'skip')).ok, false);
  assert.equal(modelCalls, 0);

  const schedule = await invoke('schedule:preview', 'ai-schedule', '낼 오후 3시에 책 반납하라고 해');
  assert.equal(schedule.understoodText, '내일 오후 3시 책 반납 리마인더');
  assert.equal(schedule.calendarTarget, target.name);
  assert.equal(schedules.records().length, 0);
  assert.equal((await invoke('schedule:confirm', 'other-id', true)).ok, false);
  await assert.rejects(invoke('schedule:confirm', 'ai-schedule'), /PROMPT_REQUEST_DENIED/);
  await assert.rejects(invoke('schedule:confirm', 'ai-schedule', 'true'), /SCHEDULE_ACTION_FAILED/);
  assert.equal((await invoke('schedule:confirm', 'ai-schedule', false)).ok, true);
  assert.equal(schedules.records().length, 1);
  assert.equal(calendarWrites, 0);
  assert.deepEqual(calendar.state().pending, []);
  assert.equal((await invoke('schedule:confirm', 'ai-schedule', true)).ok, true);
  assert.equal(calendarWrites, 0, 'confirming a locally saved request again cannot add it to the calendar');

  const aiOptIn = await invoke('schedule:preview', 'ai-opt-in', '낼 오후 3시에 책 반납하라고 해');
  assert.equal(aiOptIn.calendarTarget, target.name);
  assert.equal(calendarWrites, 0, 'an interpretation cannot itself authorize a calendar write');
  assert.equal((await invoke('schedule:confirm', 'ai-opt-in', true)).ok, true);
  assert.equal(calendarWrites, 1);

  const timer = await invoke('timer:submit', 'ai-timer', '라면 3분만 재줘');
  assert.equal(timer.preview.aiTimer.durationMs, 180000);
  assert.equal(timers.views().length, 0);
  await invoke('schedule:discard');
  assert.equal((await invoke('schedule:ai-timer-confirm', 'ai-timer', 'hidden', false)).ok, false);
  assert.equal(timers.views().length, 0);
  await invoke('timer:submit', 'ai-timer', '라면 3분만 재줘');
  assert.equal((await invoke('schedule:confirm', 'ai-timer', false)).ok, false);
  assert.equal((await invoke('schedule:ai-timer-confirm', 'ai-timer', 'hidden', false)).ok, true);
  assert.equal(timers.views().length, 1);
  assert.equal(timers.views()[0].menu, 'hidden');
  await invoke('timer:submit', 'off', 'AI 쓰지 마');
  await invoke('timer:submit', 'disabled', '라면 3분만 재줘');
  assert.equal(modelCalls, 4);
  await invoke('timer:submit', 'on', 'AI 다시 써');
  assert.equal((await invoke('timer:submit', 'enabled', '라면 3분만 재줘')).preview.aiTimer.title, '라면');

  const count = schedules.records().length;
  const contextual = await invoke('schedule:preview', 'context', '오늘은 외근이고 내일 오전 8시에 서류 챙기라고 알려줘');
  assert.match(contextual.understoodText, /내일 오전 8시/);
  assert.equal(contextual.draft.localDateTime, '2026-11-22 08:00');
  assert.equal(schedules.records().length, count);
  assert.equal((await invoke('schedule:confirm', 'context', false)).ok, true);
  assert.equal(schedules.records().length, count + 1);

  const weekdays = await invoke('schedule:preview', 'weekdays', '매주 주중에만 오전 7시 운동 알람');
  assert.deepEqual(weekdays.draft.recurrence.days, [1, 2, 3, 4, 5]);
  assert.equal(schedules.recurrences().length, 0);
  assert.equal((await invoke('schedule:confirm', 'weekdays', false)).ok, true);
  assert.equal(schedules.recurrences()[0]?.label, '평일');
});
