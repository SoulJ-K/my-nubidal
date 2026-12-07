import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { TimerRepository, timerDatabasePath } from '../src/storage/timer-repository';
import { ScheduleRepository } from '../src/storage/schedule-repository';
import { ReminderService } from '../src/assistant/reminders';
import { NamedTimerConfirmation, parseNamedTimerInput, TimerService } from '../src/assistant/timer';
import { routeRequest } from '../src/assistant/request-route';
import type { ShortMonthPolicy } from '../src/shared/schedule';
import { loadOrCreateEgg, petDatabasePath } from '../src/storage/pet-repository';
import { parseQuietCommand, QuietMode } from '../src/pet/quiet-mode';
import type { GuideView } from '../src/shared/onboarding';

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-timer-'));
  let wall = 1_800_000_000_000, mono = 1000, deliveries = 0, changes = 0;
  const clock = { wall: () => wall, monotonic: () => mono };
  const create = () => new TimerService(new TimerRepository(directory), clock, report => { deliveries++; report('failed'); }, () => changes++);
  let service = create();
  t.after(() => { service.dispose(); rmSync(directory, { recursive: true, force: true }); });
  return { directory, get service() { return service; }, get deliveries() { return deliveries; }, get changes() { return changes; },
    advance(ms: number) { wall += ms; mono += ms; }, wall(ms: number) { wall += ms; },
    restart() { service.dispose(); mono = 1000; service = create(); } };
}

test('explicit durations are stored; request retries remain idempotent and concurrent timers coexist', t => {
  const f = fixture(t);
  for (const input of ['알람 맞춰줘','3시에 알려줘','0초 타이머','x'.repeat(8193),'']) assert.equal(f.service.submit('bad', input).ok, false);
  assert.equal(f.service.views().length, 0);
  assert.equal(f.service.submit('a','5분 타이머').ok,true);
  assert.equal(f.service.submit('a','5분 타이머').ok,true);
  assert.equal(f.service.submit('b','5분 타이머').ok,true);
  assert.equal(f.service.views().length,2);
});
test('named timer shorthand accepts a name and duration and leaves other requests to their readers', () => {
  for (const [input, title, durationMs] of [
    ['라면 4분', '라면', 240_000],
    ['차 3분', '차', 180_000],
    ['계란 삶기 7분 15초', '계란 삶기', 435_000],
    ['Pomodoro 1시간 5초', 'Pomodoro', 3_605_000],
  ] as const) {
    const parsed = parseNamedTimerInput(input);
    assert.deepEqual(parsed, { title, durationMs, input: `${input} 타이머` });
  }
  for (const input of [
    '4분', '라면4분', '라면 4분 타이머', '4분 타이머 차', '라면 0초', '라면 -4분', '차 1.5분',
    '차 2초 3분', '차 3분 2분', '차 9999999999999999시간', '차 3분 뒤 알려줘', '차 3분으로 맞춰줘',
    '회의 4시에', '회의 4시 10분', '회의 16:30 4분', '내일 회의 4분', '매월 회의 4분', '월간 회의 4분',
    '이번 달 회의 4분', '월요일 회의 4분', '2주 뒤 금요일 회의 4분', '오늘은 차 3분',
    '회의3월 4분', '스케줄 회의 4분', '할 일 4분', '차 3분 캘린더는 필요 없어', '간식 3분 취소',
    '정오 휴식 5분', '자정에 약 4분', '정오회의 3분', '격주 운동 20분', '격 월 점검 4분', '매년 점검 4분',
    '두 달 뒤 점검 3분', '다섯 달 정도 후에 점검 3분', '3개월 후 점검 3분', '점검3개월후 3분', '석달후 점검 3분',
    '두달뒤점검 3분', '내년 점검 5분',
  ]) assert.equal(parseNamedTimerInput(input), null, input);
});

test('named timer confirmation starts once, timing from Start, and rejects replaced, discarded or expired cards', t => {
  const f = fixture(t);
  let now = 1000;
  const pending = new NamedTimerConfirmation(f.service, () => now);
  const first = pending.preview('라면 4분')!;
  const second = pending.preview('차 3분')!;
  assert.equal(pending.confirm(first.id, 'default', false).timerReconfirm, true);
  assert.equal(f.service.records().length, 0);
  f.advance(30_000);
  assert.equal(pending.confirm(second.id, 'hidden', false).ok, true);
  const rows = f.service.views();
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].id, rows[0].title, rows[0].remainingMs, rows[0].menu],
    [second.id, '차', 180_000, 'hidden']);
  assert.equal(pending.confirm(second.id, 'hidden', false).ok, false);

  const cancelled = pending.preview('계란 7분')!;
  pending.discard();
  assert.equal(pending.confirm(cancelled.id, 'default', false).timerReconfirm, true);
  const expired = pending.preview('라면 4분')!;
  now += 120_000;
  assert.equal(pending.confirm(expired.id, 'default', false).timerReconfirm, true);
  assert.equal(f.service.records().length, 1);
});

test('a named timer pin replacement requires confirmation against the current pinned timer', t => {
  const f = fixture(t);
  const pending = new NamedTimerConfirmation(f.service);
  f.service.submit('pinned', '5분 타이머', { menu: 'pinned' });
  const draft = pending.preview('차 3분')!;
  assert.equal(pending.confirm(draft.id, 'pinned', true).ok, false);
  assert.equal(pending.confirm(draft.id, 'pinned', false).needsPinConfirmation, true);
  assert.equal(f.service.views().length, 1);
  f.service.submit('other', '10분 타이머', { menu: 'pinned', replacePinnedId: 'pinned' });
  assert.equal(pending.confirm(draft.id, 'pinned', true).needsPinConfirmation, true);
  assert.equal(f.service.views().length, 2);
  assert.equal(pending.confirm(draft.id, 'pinned', true).ok, true);
  assert.equal(f.service.views().length, 3);
  assert.equal(f.service.views().find(row => row.menu === 'pinned')?.id, draft.id);
});

test('prompt handlers gate shorthand by stage and window, and only unrecognized child input reaches AI', async t => {
  const f = fixture(t);
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  class HiddenWindow extends EventEmitter {
    private visible = false;
    readonly webContents = Object.assign(new EventEmitter(), {
      mainFrame: { url: '' }, send() {}, setWindowOpenHandler() {},
      session: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} },
    });
    setContentProtection() {}
    isDestroyed() { return false; }
    isMinimized() { return false; }
    setTitle(_title: string) {}
    isFocused() { return this.visible; }
    isVisible() { return this.visible; }
    show() { this.visible = true; }
    focus() {}
    blur() {}
    hide() { this.visible = false; this.emit('hide'); }
    destroy() {}
    async loadFile(file: string) { this.webContents.mainFrame.url = pathToFileURL(file).href; }
  }
  const entry = path.join(__dirname, '../src/main/prompt-window.js');
  const realRequire = createRequire(entry);
  const exports = {} as typeof import('../src/main/prompt-window');
  runInNewContext(readFileSync(entry, 'utf8'), {
    exports, __dirname: path.dirname(entry), process, clearTimeout,
    require: (name: string) => name === 'electron' ? {
      BrowserWindow: HiddenWindow,
      ipcMain: { handle: handlers.set.bind(handlers), removeHandler: handlers.delete.bind(handlers) },
    } : realRequire(name),
  });
  let stage: 'egg' | 'baby' | 'child' = 'egg';
  let aiCalls = 0, settingsOpened = 0;
  type Factory = typeof exports.createPromptWindows;
  const schedules = new ReminderService(new ScheduleRepository(f.directory), Date.now, undefined, () => {}, { child: () => stage === 'child' });
  const panels = await exports.createPromptWindows(f.service, false, schedules, undefined, {
    card: new HiddenWindow(), api: {}, namedTimersAvailable: () => stage !== 'egg',
    ai: { interpreter: { cancel() {}, async propose() { aiCalls++; return null; } } },
    notificationGuidance: {
      available: () => stage !== 'egg', read: async () => 'denied',
      openSettings: async () => { settingsOpened++; return true; },
    },
    appleCalendar: {
      available: () => stage !== 'egg', child: () => stage === 'child',
      service: { state: () => ({ providers: ['icloud'], target: null, pending: [] }),
        selection: () => null, writableSelection: () => null, dispose() {}, closePrompt() {} },
    },
  } as unknown as Parameters<Factory>[4]);
  t.after(() => { panels.dispose(); schedules.dispose(); });
  const send = (channel: string, owner: typeof panels.prompt, ...args: unknown[]) =>
    handlers.get(channel)!({ sender: owner.webContents, senderFrame: owner.webContents.mainFrame }, ...args);
  const preview = async (text: string) => (await send('timer:submit', panels.prompt, 'test-request', text)) as {
    preview?: { namedTimer?: { id: string } };
  };
  const confirm = (id: string) => send('timer:confirm-named', panels.prompt, id, 'default', false) as { ok: boolean };
  assert.equal((await preview('라면 4분')).preview, undefined, 'hidden window');
  panels.open();
  assert.equal((await preview('라면 4분')).preview, undefined, 'egg stage');
  stage = 'baby';
  const old = (await preview('라면 4분')).preview!.namedTimer!;
  assert.equal(f.service.records().length, 0);
  assert.throws(() => send('timer:confirm-named', panels.notice, old.id, 'default', false), /PROMPT_REQUEST_DENIED/);
  send('prompt:close', panels.prompt);
  assert.equal((await preview('라면 4분')).preview, undefined, 'hidden baby window');
  panels.open();
  assert.equal(confirm(old.id).ok, false);
  stage = 'child';
  const fresh = (await preview('차 3분')).preview!.namedTimer!;
  assert.equal(aiCalls, 0);
  assert.equal(confirm(fresh.id).ok, true);
  assert.equal(confirm(fresh.id).ok, false);
  assert.equal(f.service.records().length, 1);
  const scheduled = await send('schedule:preview', panels.prompt, 'schedule-request', '내일 오후 4시 회의 3분 리마인더') as { ok: boolean };
  assert.equal(scheduled.ok, true);
  assert.equal((await preview('정해진 규칙 밖 부탁')).preview, undefined);
  assert.equal(aiCalls, 1);
  assert.equal(await send('notification-guidance:read', panels.prompt), 'unavailable');
  assert.equal(await send('notification-guidance:open-settings', panels.prompt), false);
  assert.equal(await send('apple-calendar:state', panels.prompt), null);
  assert.equal(panels.openSettings(), true);
  assert.equal(await send('notification-guidance:read', panels.prompt), 'denied');
  assert.equal(settingsOpened, 0);
  assert.equal(await send('notification-guidance:open-settings', panels.prompt), true);
  assert.equal(settingsOpened, 1);
  assert.deepEqual(await send('apple-calendar:state', panels.prompt), { providers: ['icloud'], target: null, pending: [] });
  panels.open();
  assert.equal(await send('notification-guidance:open-settings', panels.prompt), false);
  assert.equal(await send('apple-calendar:state', panels.prompt), null);
});
test('live timer ignores wall clock changes and emits once on monotonic deadline', t => {
  const f = fixture(t); f.service.submit('a','5분 타이머');
  f.wall(3_600_000); f.service.tick(); assert.equal(f.deliveries,0);
  f.wall(-7_200_000); f.advance(299999); f.service.tick(); assert.equal(f.deliveries,0);
  f.advance(1); f.service.tick(); f.service.tick();
  assert.equal(f.deliveries,1); assert.equal(f.service.views()[0].reason,'on-time');
  assert.equal(f.service.views()[0].systemDelivery,'failed');
  assert.equal(f.service.views()[0].appDisplayed,false);
  f.service.displayed('a'); assert.equal(f.service.views()[0].appDisplayed,true);
});
test('cancel is persisted, idempotent and never notifies after restart', t => {
  const f = fixture(t); f.service.submit('a','5분 타이머'); assert.equal(f.service.cancel('a').ok,true);
  assert.equal(f.service.cancel('a').ok,false); f.advance(400000); f.restart(); f.service.tick();
  assert.equal(f.deliveries,0); assert.equal(f.service.views().length,0);
  assert.equal(f.service.submit('a','5분 타이머').ok,false);
});
test('restart restores future timer with its original deadline', t => {
  const f = fixture(t); f.service.submit('a','5분 타이머'); f.advance(120000); f.restart();
  assert.equal(f.service.views()[0].remainingMs,180000);
  f.advance(180000); f.service.tick(); assert.equal(f.deliveries,1);
});
test('overdue restart restores inbox without a burst of OS notifications, acknowledgement persists', t => {
  const f = fixture(t); f.service.submit('a','5분 타이머'); f.advance(600000); f.restart();
  assert.equal(f.service.views()[0].reason,'recovered'); assert.equal(f.deliveries,0);
  assert.equal(f.service.views()[0].systemDelivery,'not-requested');
  f.restart(); assert.equal(f.service.views().length,1);
  f.service.acknowledge('a'); f.restart(); assert.equal(f.service.views().length,0);
});
test('sleep resume catches a past deadline without calling it on-time; past timer can then be cancelled', t => {
  const f = fixture(t); f.service.submit('a','5분 타이머'); f.wall(360000); f.service.resume();
  assert.equal(f.deliveries,1); assert.equal(f.service.views()[0].reason,'late');
  assert.equal(f.service.cancel('a').ok,true);
});
test('unknown notification result and unconfirmed app display survive a delivery interruption', t => {
  const f = fixture(t); f.service.submit('a','5분 타이머');
  const store = new TimerRepository(f.directory); store.due('a','on-time'); store.delivery('a','requested'); store.close();
  f.restart(); assert.equal(f.service.views()[0].systemDelivery,'unknown');
  assert.equal(f.service.views()[0].appDisplayed,false); assert.equal(f.deliveries,0);
});
test('timer operations do not touch the pet database', t => {
  const f = fixture(t); loadOrCreateEgg(f.directory); const original = readFileSync(petDatabasePath(f.directory));
  f.service.submit('a','5분 타이머'); f.advance(300000); f.service.tick(); f.restart();
  assert.deepEqual(readFileSync(petDatabasePath(f.directory)), original);
});
test('invalid timer storage is preserved rather than replaced', t => {
  const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-invalid-timer-'));
  t.after(() => rmSync(directory, { recursive:true, force:true }));
  new TimerRepository(directory).close();
  writeFileSync(timerDatabasePath(directory), 'preserve invalid data');
  assert.throws(() => new TimerRepository(directory), /TIMER_STORAGE_INVALID/);
  assert.equal(readFileSync(timerDatabasePath(directory),'utf8'), 'preserve invalid data');
});
test('a failed write cannot announce registration success', t => {
  const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-failed-timer-'));
  t.after(() => rmSync(directory,{ recursive:true,force:true }));
  const store = new TimerRepository(directory);
  const service = new TimerService(store, { wall: () => Date.now(), monotonic: () => 0 }, () => {}, () => {});
  store.insert = () => { throw new Error('write failed'); };
  assert.throws(() => service.submit('a','5분 타이머'), /write failed/);
  assert.equal(service.views().length,0); service.dispose();
});
test('wall edit before a reported suspend does not shorten a running timer', t => {
  const f = fixture(t); f.service.submit('a','5분 타이머'); f.wall(3600000);
  f.service.suspend(); f.wall(120000); f.service.resume();
  assert.equal(f.deliveries,0); assert.equal(f.service.views()[0].remainingMs,180000);
  f.advance(180000); f.service.tick(); assert.equal(f.deliveries,1);
});

test('prompt countdown follows its deadline and cancels with its saved result intact', async t => {
  const f = fixture(t);
  const named = new NamedTimerConfirmation(f.service, () => now);
  type Handler = (event?: Record<string, unknown>) => unknown;
  let focused: Element | undefined;
  class Element {
    value = ''; textContent = ''; hidden = false; disabled = false;
    dataset: Record<string,string> = {}; isConnected = true;
    get childElementCount() { return this.children.length; }
    children: Element[] = [];
    onclick?: () => Promise<void>;
    parentElement?: Element;
    private listeners = new Map<string, Handler[]>();
    private attributes = new Map<string, string>();
    classList = { toggle: () => {} };
    addEventListener(name: string, handler: Handler) {
      this.listeners.set(name, [...(this.listeners.get(name) ?? []), handler]);
    }
    async emit(name: string, event: Record<string, unknown> = {}) {
      await Promise.all((this.listeners.get(name) ?? []).map(handler => handler(event)));
    }
    setAttribute(name: string, value: string) { this.attributes.set(name, value); }
    removeAttribute(name: string) { this.attributes.delete(name); }
    getAttribute(name: string) { return this.attributes.get(name) ?? null; }
    toggleAttribute(_name: string, _value?: boolean) {}
    focus() { if (!this.disabled) focused = this; }
    scrollIntoView() {}
    replaceChildren() { this.textContent = ''; this.children = []; }
    append(...children: Element[]) { this.children.push(...children); }
    prepend(...children: Element[]) { this.children.unshift(...children); }
    querySelectorAll(selector: string): Element[] {
      const attribute = /^\[data-([a-z-]+)\]$/.exec(selector)?.[1]?.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());
      if (!attribute) return [];
      return this.children.flatMap(child => [...(attribute in child.dataset ? [child] : []), ...child.querySelectorAll(selector)]);
    }
    querySelector(selector: string) { return this.querySelectorAll(selector)[0]; }
  }
  const elements = new Map<string, Element>();
  const find = (selector: string) => {
    if (!elements.has(selector)) elements.set(selector, new Element());
    return elements.get(selector)!;
  };
  const document = new Element() as Element & {
    querySelector: (selector: string) => Element;
    createElement: () => Element;
    querySelectorAll: () => Element[];
    hidden: boolean;
  };
  document.querySelector = find;
  document.createElement = () => new Element();
  document.querySelectorAll = (selector?: string) => selector ? [...elements.values()].flatMap(root => root.querySelectorAll(selector)) : [];
  document.hidden = false;
  find('#egg-guide').parentElement = find('main');
  find('#schedule-clarification').setAttribute('aria-label', '시각 확인');
  let now = 0, nextTimer = 0, closes = 0, nextId = 0;
  let scheduleNow = new Date(2027, 0, 31, 17, 59).getTime();
  const scheduleDirectory = mkdtempSync(path.join(tmpdir(), 'jarvis-prompt-monthly-'));
  const schedules = new ReminderService(new ScheduleRepository(scheduleDirectory), () => scheduleNow, undefined, () => {}, { child: () => true });
  t.after(() => { schedules.dispose(); rmSync(scheduleDirectory, { recursive: true, force: true }); });
  const timers = new Map<number, { due: number; callback: () => void }>();
  const setFakeTimeout = (callback: () => void, delay: number) => {
    const id = ++nextTimer;
    timers.set(id, { due: now + delay, callback });
    return id;
  };
  const advance = (milliseconds: number) => {
    now += milliseconds;
    for (const [id, timer] of [...timers]) {
      if (timer.due <= now) { timers.delete(id); timer.callback(); }
    }
  };
  let onClose = () => {}, onOpen = () => {};
  let hasTimer = false;
  let showBundle = false;
  let bundleCount = 2;
  let assistantRefresh = () => {};
  let guideRefresh = () => {};
  let guideView: GuideView | null = null;
  let memoRequests = 0, memoDiscards = 0, confirmedMemo: string | undefined;
  let namedConfirmCalls = 0, aiConfirmCalls = 0, latestNamedId: string | undefined;
  const quiet = new QuietMode(() => new Date(2026, 10, 22, 10).getTime() + now, () => now);
  let openCalls = 0;
  let finishOpen: (value: { ok: boolean; message: string }) => void = () => {};
  const window = {
    requestRoute: { route: async (text: string) => routeRequest(text, true) },
    appPanel: { available: true },
    bundlePanel: { open: () => { openCalls++; return new Promise(resolve => { finishOpen = resolve; }); } },
    onboarding: { read: async () => guideView, subscribe: (handler: () => void) => { guideRefresh = handler; } },
    memoPanel: {
      ask: async () => {
        if (guideView?.step !== 'memo-save') return null;
        memoRequests++;
        return { kind: 'confirm', token: 'synthetic-memo', text: '합성 메모', message: '확인해 주세요.' };
      },
      discard: async () => { memoDiscards++; },
      confirm: async (token: string) => { confirmedMemo = token; return { ok: true, message: '기억했어요.' }; },
    },
    appleCalendar: { state: async () => null, doneChoosing: async () => {} },
    assistantPanel: {
      read: async () => showBundle ? { stage: 'baby', canBundleLinks: true, card: null, items: ['a', 'b'].map(id => ({
        id, kind:'alarm', title:id, status:'pending', dueAt:0, remainingMs:300000, delivery:'not-requested', acknowledged:false, bundleLinkCount:bundleCount,
      })) } : ({stage:'egg',card:null,items:hasTimer ? [{id:'timer',kind:'timer',title:'타이머',status:'pending',timerState:'pending',dueAt:0,remainingMs:300000,delivery:'not-requested',acknowledged:false}] : []}),
      submitTimer: async () => ({ok:true,message:'저장했습니다.'}),
      action: async () => {hasTimer=false;return {ok:true,message:'타이머를 취소했습니다.'};},
      subscribe: (handler: () => void) => { assistantRefresh = handler; },
    },
    timerPanel: {
      quiet: async (input: string) => {
        const command = parseQuietCommand(input);
        return command ? quiet.apply(command) : null;
      },
      read: async () => hasTimer ? [{ id: 'timer', status: 'pending', dueAt: 0 }] : [],
      cancel: async () => { hasTimer = false; return { ok: true, message: '타이머를 취소했습니다.' }; },
      submit: async (_id: string, input: string) => {
        if (input === '기존 AI 시험') return { ok: false, preview: {
          ok: false, aiTimer: { id: 'ai-test', title: '차', durationMs: 180_000 }, understoodText: '차 3분 타이머', message: '확인해 주세요.',
        } };
        const draft = named.preview(input);
        if (!draft) return { ok: true, message: '저장했습니다.' };
        latestNamedId = draft.id;
        return { ok: false, preview: { ok: false, namedTimer: draft, message: '시작을 누르면 시간을 재기 시작해요.' } };
      },
      confirmNamed: async (id: string) => { namedConfirmCalls++; return named.confirm(id, 'default', false); },
      close: async () => { closes++; onClose(); },
      onClose: (handler: () => void) => { onClose = handler; },
      onOpen: (handler: () => void) => { onOpen = handler; },
      subscribe: () => {},
    },
    schedulePanel: {
      read: async () => schedules.views(), discard: async () => { named.discard(); schedules.discard(); }, subscribe: () => {},
      preview: async (id: string, input: string) => input.startsWith('매달') ? schedules.preview(id, input) : ({
        ok: true, message: '저장 전 확인해 주세요.', draft: {
          id: 'draft', kind: 'alarm', localDateTime: '2026-10-01T09:00', timeZone: 'Asia/Seoul',
          utcOffsetMinutes: 540, content: '확인',
        },
      }),
      chooseShortMonth: async (id: string, policy: ShortMonthPolicy) => schedules.chooseShortMonth(id, policy),
      confirm: async (id: string) => schedules.confirm(id),
      confirmAITimer: async () => { aiConfirmCalls++; return { ok: true, message: '저장했습니다.' }; },
    },
  };
  runInNewContext(readFileSync(path.join(__dirname, '../src/renderer/prompt.js'), 'utf8'), {
    document, window, performance: { now: () => now },
    crypto: { randomUUID: () => `request-${++nextId}` },
    setInterval: () => 0, setTimeout: setFakeTimeout, clearTimeout: (id: number) => timers.delete(id),
  });
  const input = find('#request'), form = find('#timer-form'), result = find('#result');
  const submit = async (value: string) => {
    input.value = value;
    await form.emit('submit', { preventDefault: () => {} });
  };

  await submit('5분 타이머');
  assert.equal(result.textContent, '저장했습니다. 8초 뒤 입력창이 닫힙니다.');
  advance(1000); assert.match(result.textContent, /7초 뒤/);
  advance(1000); assert.match(result.textContent, /6초 뒤/);
  advance(3500); assert.match(result.textContent, /3초 뒤/, 'a delayed update recalculates elapsed time');
  advance(2500); assert.equal(closes, 1, 'the original eight-second deadline closes the prompt');

  onOpen();
  await submit('5분 타이머');
  const staleAfterClose = [...timers.values()][0]!.callback;
  onClose(); onOpen();
  await submit('5분 타이머');
  staleAfterClose();
  assert.equal(closes, 1, 'a previous window session cannot close a reopened prompt');
  assert.match(result.textContent, /8초 뒤/);
  // Bringing an already visible prompt forward does not replay the open signal.
  advance(1000); assert.match(result.textContent, /7초 뒤/);
  const staleAfterNewRequest = [...timers.values()][0]!.callback;
  await submit('잘했어');
  staleAfterNewRequest();
  assert.equal(closes, 1, 'an earlier request cannot close a newer result');
  assert.match(result.textContent, /8초 뒤/);

  await document.emit('pointerdown');
  assert.equal(result.textContent, '저장했습니다.');
  advance(10000); assert.equal(closes, 1);
  await submit('안녕');
  input.value = '다음 요청'; await input.emit('input');
  assert.equal(result.textContent, '저장했습니다.', 'editing keeps the saved result but cancels closing');
  advance(10000); assert.equal(closes, 1);
  await submit('안녕');
  await document.emit('keydown', { key: 'x' });
  assert.equal(result.textContent, '저장했습니다.', 'keyboard work cancels the closing notice');
  advance(10000); assert.equal(closes, 1);
  await submit('안녕');
  await input.emit('compositionstart');
  assert.equal(result.textContent, '저장했습니다.');
  advance(10000); assert.equal(closes, 1, 'Korean composition prevents closing');

  onClose(); onOpen();
  await submit('안녕');
  const staleAfterEscape = [...timers.values()][0]!.callback;
  await document.emit('keydown', { key: 'Escape', preventDefault: () => {} });
  assert.equal(closes, 2, 'Escape closes the prompt');
  onOpen();
  await submit('안녕');
  staleAfterEscape();
  assert.equal(closes, 2, 'Escape cancels the old countdown before reopening');
  onClose(); onOpen();
  hasTimer = true;
  await submit('5분 타이머');
  await Promise.resolve();
  const article=find('#timers').children[0]!;
  const actions=article.children[article.children.length-1];
  await actions.children.find(button=>button.textContent==='취소')!.onclick!();
  assert.equal(result.textContent, '타이머를 취소했습니다.');
  await document.emit('keydown', { key: 'x' });
  assert.equal(result.textContent, '타이머를 취소했습니다.', 'interaction cannot restore stale registration success');
  onClose(); onOpen();
  await submit('내일 9시 알람 확인');
  assert.equal(result.textContent, '저장 전 확인해 주세요.');
  assert.equal(timers.size, 0, 'calendar preview never starts auto-close');

  await t.test('monthly choice has a named region, receives focus, and shows a replacement date before saving', async () => {
    await submit('매달 31일 오후 6시 점검 알려줘');
    const clarification = find('#schedule-clarification');
    const [skip, lastDay] = find('#schedule-choices').children;
    const confirm = find('#schedule-confirm');
    assert.equal(clarification.hidden, false);
    assert.equal(clarification.getAttribute('aria-label'), '31일이 없는 달의 알림 방식');
    assert.equal(skip.textContent, '그 달은 건너뛰기');
    assert.equal(lastDay.textContent, '그 달의 마지막 날에 알리기');
    assert.equal(focused, skip);
    let prevented = false;
    await skip.emit('keydown', { key: 'Enter', repeat: true, preventDefault: () => { prevented = true; } });
    assert.equal(prevented, true);
    await lastDay.onclick!();
    assert.equal(clarification.hidden, true);
    assert.equal(clarification.getAttribute('aria-label'), '시각 확인');
    assert.equal(focused, confirm);
    assert.match(find('#schedule-summary').textContent, /2027-01-31 18:00/);
    scheduleNow += 60_000;
    confirm.onclick!();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(schedules.records().length, 0);
    assert.match(result.textContent, /첫 회차가 지났어요.*2027-02-28 18:00/);
    assert.match(find('#schedule-summary').textContent, /말일[\s\S]+2027-02-28 18:00/);
    assert.equal(focused, confirm);
    confirm.onclick!();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(schedules.records()[0]?.localDateTime, '2027-02-28 18:00');
    assert.equal(focused, input);
  });

  await t.test('named timer card starts only from its Start button; edit, cancel and close retire it', async () => {
    const card = find('#schedule-confirmation'), confirm = find('#schedule-confirm'), cancel = find('#schedule-edit');
    await submit('라면 4분');
    assert.equal(card.hidden, false);
    assert.equal(confirm.textContent, '시작');
    assert.equal(cancel.textContent, '취소');
    assert.match(find('#schedule-summary').textContent, /4분\n라면/);
    assert.equal(f.service.records().length, 0);
    assert.equal(timers.size, 0, 'a preview waits for the user');
    const stale = latestNamedId!;
    await cancel.onclick!();
    assert.equal(card.hidden, true);
    assert.equal(named.confirm(stale, 'default', false).timerReconfirm, true);

    for (const leave of [() => input.emit('input'), async () => { onClose(); onOpen(); }]) {
      await submit('차 3분');
      const previous = latestNamedId!;
      await leave();
      assert.equal(card.hidden, true);
      assert.equal(named.confirm(previous, 'default', false).timerReconfirm, true);
    }

    await submit('차 3분');
    await Promise.all([confirm.onclick!(), confirm.onclick!()]);
    await Promise.resolve();
    assert.equal(namedConfirmCalls, 1);
    assert.equal(f.service.records().length, 1);
    assert.equal(card.hidden, true);
    assert.match(result.textContent, /타이머를 시작했어요/);

    await submit('기존 AI 시험');
    assert.equal(confirm.textContent, '이 내용으로 등록');
    assert.match(find('#ai-understood').textContent, /알아들은 말/);
    await confirm.onclick!();
    await Promise.resolve();
    assert.equal(aiConfirmCalls, 1);
    assert.equal(namedConfirmCalls, 1);
  });

  await t.test('quiet commands precede practice gating and preserve the selected guide and memo draft', async () => {
    const renderGuide = async (next: GuideView | null) => {
      guideView = next; guideRefresh(); await new Promise(resolve => setImmediate(resolve));
    };
    const base = { targetId: null, armedId: null, timerEnded: false, timerUnavailable: false, canClean: false, skipped: false };
    const draftInput = async (value: string) => {
      input.value = value;
      await input.emit('input');
      await submit(value);
    };
    await renderGuide({ ...base, stage: 'baby', step: 'task' });
    await draftInput('30분 동안 조용히 해 줘');
    assert.match(result.textContent, /종료 예정/);
    assert.equal(quiet.active, true);
    assert.match(find('#egg-guide-title').textContent, /오늘 할 일/);
    await draftInput('이제 괜찮아');
    assert.equal(quiet.active, false);
    assert.match(find('#egg-guide-title').textContent, /오늘 할 일/);
    await renderGuide({ ...base, stage: 'child', step: 'memo-save', armedId: 'guide-memo' });
    await draftInput('합성 메모 기억해 줘');
    const memoCard = find('#memo-confirmation');
    assert.equal(memoCard.hidden, false);
    await draftInput('1분만 조용히');
    await draftInput('이제 괜찮아');
    assert.equal(memoRequests, 1, 'quiet commands never reach the practice reader');
    assert.equal(memoDiscards, 0, 'the original draft survives');
    assert.equal(memoCard.hidden, false);
    await find('#memo-save').onclick!();
    assert.equal(confirmedMemo, 'synthetic-memo');
    assert.equal(timers.size, 0, 'quiet replies leave the practice window open');
    await renderGuide(null);
  });

  await t.test('bundle open progress and result follow the item across redraws and clear on close', async () => {
    const redraw = async () => { assistantRefresh(); await new Promise(resolve => setImmediate(resolve)); };
    const controls = (id: string) => find('#timers').querySelectorAll('[data-bundle-item]').find(row => row.dataset.bundleItem === `alarm:${id}`)!;
    const open = (id: string) => controls(id).querySelector('[data-bundle-open]');
    const feedback = (id: string) => controls(id).querySelector('[data-bundle-open-result]');
    onClose();
    showBundle = true;
    await redraw();
    const first = open('a');
    const pending = first.onclick!();
    assert.match(feedback('a').textContent, /요청하는 중/);
    bundleCount++;
    await redraw();
    assert.notEqual(open('a'), first);
    assert.equal(open('a').disabled, true);
    assert.match(feedback('a').textContent, /요청하는 중/);
    await open('a').onclick!();
    assert.equal(openCalls, 1);
    finishOpen({ ok: false, message: '2개 중 1개 열기를 요청했어요.' });
    await pending;
    assert.match(feedback('a').textContent, /2개 중 1개/);
    assert.equal(feedback('a').dataset.error, 'true');
    assert.equal(feedback('b').textContent, '');
    bundleCount++;
    await redraw();
    assert.match(feedback('a').textContent, /2개 중 1개/);

    const late = open('a').onclick!();
    onClose();
    finishOpen({ ok: true, message: '이전 입력창의 결과' });
    await late;
    assert.equal(feedback('a').textContent, '');
    assert.equal(open('a').disabled, false);
  });
});
