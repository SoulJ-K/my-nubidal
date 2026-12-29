import type { PreparationService } from '../assistant/preparation';
import { isGuideAction, isGuideId, type EggOnboarding } from './egg-onboarding';
import type { ChildOnboarding } from './child-onboarding';
import type { BabyOnboarding } from './baby-onboarding';
import type { GuideStage } from '../shared/onboarding';
import type { OnDeviceInterpretation } from '../assistant/on-device-interpretation';
import { NamedTimerConfirmation, parseTimerInput } from '../assistant/timer';
import type { TaskService } from '../assistant/tasks';
import { panelAction, menuMode, requestId } from '../assistant/panel-input';
import type { AssistantPanelAPI, AssistantPanelState } from '../shared/assistant-panel';
import { parseBabyInput, type SocialCommand } from '../pet/baby-social';
import { parseQuietCommand, type QuietCommand } from '../pet/quiet-mode';
import { BrowserWindow, dialog, ipcMain, screen, shell, type IpcMainInvokeEvent } from 'electron';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { TimerService } from '../assistant/timer';
import type { ReminderService } from '../assistant/reminders';
import { todayQuestionHint } from '../assistant/today-summary';
import { routeRequest } from '../assistant/request-route';
import { parseProposalToggle } from '../assistant/move-proposal';
import type { TodaySnapshot } from '../shared/today-summary';
import type { MemoService } from '../assistant/memos';
import { queryPhraseView, type QueryPhraseService } from '../assistant/query-phrases';
import { memoCandidate } from '../assistant/memo-request';
import { normalizePageUrl, type PageDetails, type PageReply, type PageTarget } from '../shared/page-link';
import type { PanelController } from '../assistant/panel-controller';
import { appLinkName, sameInstalledApp, type AppLinkReply } from '../shared/app-link';
import { resolveInstalledApp } from './installed-app';
import { BUNDLE_LINK_LIMIT } from '../shared/bundle-links';
import { openBundleLinks, removeBundleLink } from './bundle-links';
import { calendarReconfirmation, type AppleCalendarService } from '../assistant/apple-calendar';
import type { CalendarSelection } from '../storage/apple-calendar-repository';
import { timedScheduleRegistration } from '../assistant/time-parser';
import { calendarDirective } from '../shared/apple-calendar';
import type { SchedulePreview } from '../shared/schedule';
import type { NotificationIntroduction } from './notification-introduction';
import type { NotificationGuidanceAPI, SettingsSection } from '../shared/notification-guidance';

/** Separate focusable input; the pet window stays non-activating. */
/** Shown for a sentence none of the readers (today/day question, spoken edit, schedule, snack, baby phrase, timer) accept. */
export const UNKNOWN_REQUEST_HINT = '아직 못 알아듣는 말이에요. 이런 말을 알아들어요: 라면 3분 타이머 · 내일 오후 3시 회의 리마인더 · 10분 뒤 물 알려줘 · 오늘 뭐 있어? · 회의 알람 취소해 · 간식 먹어 · 뭐해';
export async function createPromptWindows(service: TimerService, showNotices = true, schedules?: ReminderService, interact?: (command: SocialCommand) => string | null, assistant?: {
    api: Omit<AssistantPanelAPI, 'subscribe'>; card: BrowserWindow; cardPage: string;
    discardRepeatTime?: () => void;
    namedTimersAvailable?: () => boolean;
    /** Read-only today card (D-076); the input window alone may ask. */
    /** `question` undefined reads today; a day question string reads its range, or null when it is not one. */
    today?: (question?: string, remainingTasks?: boolean) => TodaySnapshot | null;
    /** 「제안 그만」/「제안 다시 해 줘」 for the child (D-089); null before the child stage. */
    proposals?: (on: boolean) => string | null;
    quiet?: (command: QuietCommand) => { ok: boolean; message: string };
    /** The child's 「기억해 줘」 board (D-091 ②); it answers null before the child stage. */
    tasks?: Pick<TaskService, 'ask' | 'prepare' | 'confirm' | 'complete' | 'discard'> &
      Partial<Pick<TaskService, 'addCheck' | 'completeCheck'>>;
    preparation?: Pick<PreparationService, 'links' | 'setLink'>;
    canLinkPreparation?: () => boolean;
    memos?: Pick<MemoService, 'ask' | 'confirm' | 'remove' | 'discard'>;
    queryPhrases?: QueryPhraseService;
    guide?: EggOnboarding;
    babyGuide?: BabyOnboarding;
    childGuide?: ChildOnboarding;
    ai?: { interpreter: OnDeviceInterpretation; toggle(on: boolean): { ok: boolean; message: string } | null };
    pages?: { read(target: PageTarget): PageDetails; save(target: PageTarget, url: unknown, autoOpen?: boolean): PageReply };
    apps?: Pick<PanelController, 'readApp' | 'saveApp'>;
    bundles?: Pick<PanelController, 'readBundle' | 'changeBundle'>;
    appleCalendar?: { service: AppleCalendarService; available(): boolean; child(): boolean };
    notificationGuidance?: NotificationGuidanceAPI & { available(): boolean; introduction?: NotificationIntroduction };
  }) {
  const page = path.join(__dirname, '../renderer/prompt.html');
  const noticePage = path.join(__dirname, '../renderer/timer-notice.html');
  const preferences = { preload: path.join(__dirname, '../preload/prompt.js'),
    nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, spellcheck: false };
  const prompt = new BrowserWindow({ width: 460, height: 610, minWidth: 380, minHeight: 460,
    show: false, title: '누비달 · 앱 안내', autoHideMenuBar: true, minimizable: false,
    maximizable: false, fullscreenable: false, webPreferences: preferences });
  const notice = new BrowserWindow({ width: 340, height: 150, show: false,
    ...(process.platform === 'darwin' ? { type: 'panel' } : {}),
    frame: false, focusable: false, resizable: false, skipTaskbar: true, alwaysOnTop: true,
    webPreferences: preferences });
  // Both list schedule titles: keep them out of screen sharing and recording (D-093).
  prompt.setContentProtection(true); notice.setContentProtection(true);
  let disposed = false;
  let settingsMode = false;
  let morningSequence = 0;
  let appPanelSession = 0;
  let morningView: { token: number; viewed: () => void; hasTodayItems: boolean } | undefined;
  const calendar = assistant?.appleCalendar;
  const calendarForPrompt = () => prompt.isVisible() && calendar?.available() ? calendar.service : undefined;
  const guide = assistant?.guide;
  const babyGuide = assistant?.babyGuide;
  const childGuide = assistant?.childGuide;
  const ai = assistant?.ai;
  const queryPhrases = assistant?.queryPhrases;
  const canUseQueryPhrases = () => !disposed && prompt.isVisible() && !prompt.isMinimized() &&
    !guide?.view() && !babyGuide?.view() && !childGuide?.view();
  let aiTimer: { key: string; text: string } | undefined;
  const namedTimers = new NamedTimerConfirmation(service);
  const canConfirmNamedTimer = () => !disposed && prompt.isVisible() && !prompt.isMinimized() &&
    assistant?.namedTimersAvailable?.();
  const clearAI = () => { ai?.interpreter.cancel(); aiTimer = undefined; };
  const discardTimerDrafts = () => { clearAI(); namedTimers.discard(); };
  const hideGuides = () => { guide?.hide(); babyGuide?.hide(); childGuide?.hide(); };
  let listedSchedule: { id: string; at: number } | undefined;
  let listedTask: string | undefined;
  const trackListedSchedule = (state?: AssistantPanelState) => {
    const child = childGuide?.view();
    const row = child?.step === 'child-list' && state?.items.find(row =>
      row.id === child.targetId && row.dueAt === child.scheduleAt && row.kind !== 'timer');
    listedSchedule = row ? { id: row.id, at: row.dueAt } : undefined;
  };
  prompt.on('hide', () => {
    if (prompt.isVisible()) return;
    appPanelSession++; ai?.interpreter.cancel();
    namedTimers.discard();
    queryPhrases?.discard();
    morningView = undefined;
    calendar?.service.closePrompt();
    hideGuides();
    listedTask = undefined;
  });
  prompt.on('minimize', () => { appPanelSession++; namedTimers.discard(); queryPhrases?.discard(); });
  prompt.webContents.on('did-start-loading', () => { appPanelSession++; discardTimerDrafts(); queryPhrases?.discard(); morningView = undefined; listedTask = undefined; calendar?.service.closePrompt(); hideGuides(); });
  prompt.webContents.on('render-process-gone', () => { appPanelSession++; discardTimerDrafts(); queryPhrases?.discard(); morningView = undefined; listedTask = undefined; calendar?.service.closePrompt(); hideGuides(); });
  let hideNotice: ReturnType<typeof setTimeout> | undefined;
  const announced = new Set<string>();
  const valid = (event: IpcMainInvokeEvent, allowNotice = false) => {
    const target = !prompt.isDestroyed() && event.sender === prompt.webContents ? prompt :
      allowNotice && !notice.isDestroyed() && event.sender === notice.webContents ? notice : undefined;
    return target && !target.isDestroyed() && event.senderFrame === target.webContents.mainFrame &&
      event.senderFrame?.url === pathToFileURL(target === prompt ? page : noticePage).href;
  };
  const handlers: string[] = [];
  const handle = (channel: string, allowNotice: boolean, count: number, callback: (...args: unknown[]) => unknown) => {
    handlers.push(channel);
    ipcMain.handle(channel, (event, ...args: unknown[]) => {
      if (!valid(event, allowNotice) || args.length !== count) throw new Error('PROMPT_REQUEST_DENIED');
      const actionFailed = () => { throw new Error(channel.startsWith('schedule:') ? 'SCHEDULE_ACTION_FAILED' : 'TIMER_ACTION_FAILED'); };
      try {
        const result = callback(...args);
        return result instanceof Promise ? result.catch(actionFailed) : result;
      } catch { return actionFailed(); }
    });
  };
  const id = (value: unknown): string => {
    if (typeof value !== 'string' || !/^[\w-]{1,80}$/.test(value)) throw new Error('INVALID_ID');
    return value;
  };
  const requireQueryPhrases = () => {
    if (!queryPhrases || !canUseQueryPhrases()) throw new Error('QUERY_PHRASES_UNAVAILABLE');
    return queryPhrases;
  };
  handle('query-phrase:list', false, 0, () => requireQueryPhrases().list());
  handle('query-phrase:preview', false, 2, (phrase, target) => requireQueryPhrases().preview(phrase, target));
  handle('query-phrase:teach', false, 1, text => canUseQueryPhrases() ? queryPhrases?.teach(text) ?? null : null);
  handle('query-phrase:confirm', false, 1, token => requireQueryPhrases().confirm(id(token)));
  handle('query-phrase:remove', false, 2, (phrase, target) => requireQueryPhrases().remove(phrase, target));
  handle('query-phrase:discard', false, 0, () => queryPhrases?.discard());
  handle('onboarding:read', false, 0, () => prompt.isVisible() ? childGuide?.view() ?? babyGuide?.view() ?? guide?.view() ?? null : null);
  handle('onboarding:act', false, 2, (action, target) => {
    if (!prompt.isVisible() || !isGuideAction(action) || (action === 'listed' ? typeof target !== 'string' : target !== undefined)) return null;
    const key = target === undefined ? undefined : id(target);
    const child = childGuide?.view();
    if (child && childGuide) {
      if (action === 'listed' && child.step === 'child-list' &&
          (key !== listedSchedule?.id || child.scheduleAt !== listedSchedule?.at)) return child;
      if (action === 'pause' || action === 'skip') {
        if (child.step === 'child-time') schedules?.discard();
        if (child.step === 'memo-save') assistant?.memos?.discard();
      }
      return childGuide.act(action, key);
    }
    if (babyGuide?.view()) {
      if (action === 'listed' && key !== listedTask) return babyGuide.view();
      return babyGuide.act(action, key);
    }
    return guide?.act(action, key) ?? null;
  });
  const guidance = assistant?.notificationGuidance;
  const canOfferIntroduction = () => !disposed && !settingsMode && prompt.isVisible() && !prompt.isMinimized() &&
    !morningView && !guide?.view() && !babyGuide?.view() && !childGuide?.view();
  const notificationSettingsAvailable = () => settingsMode && prompt.isVisible() && !prompt.isMinimized() && guidance?.available();
  handle('notification-guidance:available', false, 0, () => notificationSettingsAvailable() === true);
  handle('notification-guidance:introduction', false, 0, () => {
    const session = appPanelSession;
    return guidance?.introduction?.claim(
      () => session === appPanelSession && canOfferIntroduction() && guidance.available(), () => guidance.read()) ?? false;
  });
  handle('notification-guidance:read', false, 0, () => notificationSettingsAvailable()
    ? guidance?.read() : 'unavailable');
  handle('notification-guidance:open-settings', false, 0, () => notificationSettingsAvailable()
    ? guidance?.openSettings() : false);
  handle('timer:read', true, 0, () => service.views());
  handle('quiet:request', false, 1, input => {
    const command = parseQuietCommand(input);
    return command ? assistant?.quiet?.(command) ?? null : null;
  });
  handle('timer:submit', false, 2, async (requestId: unknown, input: unknown) => {
    if (isGuideId(id(requestId))) throw new Error('GUIDE_REQUEST_DENIED');
    discardTimerDrafts();
    const aiToggle = typeof input === 'string' ? /^AI\s*(쓰지\s*마|다시\s*써)[.!?？]*$/i.exec(input.trim()) : null;
    if (aiToggle && prompt.isVisible() && !childGuide?.view()) {
      const result = ai?.toggle(!aiToggle[1].startsWith('쓰지'));
      if (result) return { ...result, timers: service.views() };
    }
    const command = parseBabyInput(input);
    if (command && interact) {
      const message = interact(command);
      return { ok: message !== null, message: message ?? '아기가 된 뒤에 이야기할 수 있어요.', timers: service.views() };
    }
    const toggle = parseProposalToggle(input);
    const switched = toggle === null ? null : assistant?.proposals?.(toggle) ?? null;
    if (switched !== null) return { ok: true, message: switched, timers: service.views() };
    // Try the shorthand after the other rules. Unrecognized input still uses the existing AI fallback and hint.
    if (typeof input === 'string' && !/타이머/.test(input)) {
      const namedTimer = canConfirmNamedTimer() ? namedTimers.preview(input) : null;
      if (namedTimer) return { ok: false, timers: service.views(), preview: {
        ok: false, namedTimer, message: '시작을 누르면 시간을 재기 시작해요.',
      } };
      const preview = routeRequest(input, true) === 'timer' ? await interpret(id(requestId), input) : null;
      return { ok: false, message: UNKNOWN_REQUEST_HINT, timers: service.views(), ...(preview ? { preview } : {}) };
    }
    const reply = service.submit(requestId, input);
    return reply;
  });
  handle('timer:confirm-named', false, 3, (value, mode, replace) => {
    if (!assistant || !canConfirmNamedTimer() || typeof replace !== 'boolean')
      return { ok: false, timerReconfirm: true, message: '타이머를 시작하려면 이름과 시간을 다시 보내 주세요.' };
    return namedTimers.confirm(id(value), menuMode(mode), replace);
  });
  handle('timer:cancel', false, 1, (value: unknown) => service.cancel(id(value)));
  handle('timer:ack', false, 1, (value: unknown) => service.acknowledge(id(value)));
  handlers.push('timer:displayed');
  ipcMain.handle('timer:displayed', (event, ...args: unknown[]) => {
    if (!valid(event, true) || args.length !== 1) throw new Error('PROMPT_REQUEST_DENIED');
    const owner = event.sender === prompt.webContents ? prompt : notice;
    // Chromium can report document.hidden=false for a never-shown Electron window.
    if (owner.isVisible() && !owner.isMinimized()) service.displayed(id(args[0]));
  });
  let scheduleSelection: { key: string; observed: CalendarSelection; session: number } | undefined;
  const scheduleService = () => {
    if (!schedules) throw new Error('SCHEDULE_UNAVAILABLE');
    return schedules;
  };
  // Routing only: no storage, no draft. The renderer falls back to its own cue list if this fails.
  handle('request:route', false, 1, text => typeof text === 'string' && text.length <= 500 ? routeRequest(calendarDirective(text.trim()).text, schedules?.isChild()) : 'timer');
  handle('schedule:read', true, 0, () => scheduleService().views());
  const previewSchedule = (requestId: unknown, input: unknown, changingTime: boolean): SchedulePreview => {
    const key = id(requestId);
    scheduleSelection = undefined;
    const childPractice = childGuide?.accepts('child-time', key);
    if (isGuideId(key) && !childPractice && !guide?.accepts(key, 'schedule'))
      return { ok: false, message: '안내에서 알람 또는 리마인더 체험을 먼저 시작해 주세요.' };
    if (changingTime && !childPractice) throw new Error('GUIDE_REQUEST_DENIED');
    const reply = scheduleService().preview(key, input);
    if (childPractice && childGuide && !childGuide.validateTime(reply, changingTime === true)) {
      scheduleService().discard();
      scheduleService().forgetQuestion();
      return { ok: false, message: reply.ok
        ? '시각을 빼고 날짜와 부탁을 적어 주세요. 예: 「내일 책 반납 알려 줘」'
        : reply.message };
    }
    if (isGuideId(key) && (reply.ok ? reply.draft.recurrence : reply.shortMonthDay !== undefined)) {
      scheduleService().discard();
      return { ok: false, message: '체험에는 한 번만 울리는 알람이나 리마인더를 부탁해 주세요.' };
    }
    if (reply.ok && !reply.draft.recurrence && !isGuideId(key) && !reply.calendarExcluded && !settingsMode) {
      const observed = calendarForPrompt()?.writableSelection();
      if (observed) {
        scheduleSelection = { key, observed, session: appPanelSession };
        return { ...reply, calendarTarget: observed.name };
      }
    }
    return reply;
  };
  // The caller has already exhausted its rules. Require a current, visible child input before and after the model call.
  const interpret = async (key: string, input: string): Promise<SchedulePreview | null> => {
    const canInterpret = () => schedules?.isChild() && !disposed && prompt.isVisible() && !prompt.isMinimized() &&
      !guide?.view() && !babyGuide?.view() && !childGuide?.view();
    if (!ai || !schedules || !canInterpret()) return null;
    const view = appPanelSession;
    const proposal = await ai.interpreter.propose(input);
    if (!proposal || appPanelSession !== view || !canInterpret()) return null;
    if (proposal.kind === 'timer') {
      aiTimer = { key, text: proposal.text };
      return { ok: false, aiTimer: { id: key, ...proposal.timer }, understoodText: proposal.text,
        message: '시간과 내용을 확인한 뒤 등록해 주세요. 아직 시작하지 않았어요.' };
    }
    const reply = previewSchedule(key, proposal.text, false);
    if (reply.ok ? !reply.filledTime : reply.clarification || reply.shortMonthDay !== undefined)
      return { ...reply, understoodText: proposal.text };
    schedules.discard();
    schedules.forgetQuestion();
    return null;
  };
  handle('schedule:preview', false, 2, async (key, input) => {
    discardTimerDrafts();
    const reply = previewSchedule(key, input, false);
    if (!reply.ok && reply.unrecognized && !reply.joined && !reply.calendarExcluded &&
        typeof input === 'string' && !isGuideId(id(key))) return await interpret(id(key), input) ?? reply;
    return reply;
  });
  handle('schedule:short-month', false, 2, (value, policy) => {
    discardTimerDrafts();
    scheduleSelection = undefined;
    const key = id(value);
    if (isGuideId(key)) throw new Error('GUIDE_REQUEST_DENIED');
    return scheduleService().chooseShortMonth(key, policy);
  });
  handle('schedule:practice-time', false, 2, (key, input) => { discardTimerDrafts(); return previewSchedule(key, input, true); });
  handle('schedule:ai-timer-confirm', false, 3, (value, mode, replace) => {
    const key = id(value);
    if (!assistant || aiTimer?.key !== key || !prompt.isVisible() || prompt.isMinimized() || typeof replace !== 'boolean')
      return { ok: false, message: '먼저 타이머 내용을 다시 확인해 주세요.' };
    const pending = aiTimer;
    return assistant.api.submitTimer(key, pending.text, menuMode(mode), replace).then(reply => {
      if (reply.ok && aiTimer === pending) aiTimer = undefined;
      return reply;
    });
  });
  const confirmSchedule = (value: unknown, addCalendar: unknown, clock?: unknown) => {
    const key = id(value);
    if (typeof addCalendar !== 'boolean') throw new Error('INVALID_CALENDAR_CHOICE');
    const practice = isGuideId(key);
    const childPractice = childGuide?.accepts('child-time', key);
    if (practice && !childPractice && !guide?.accepts(key, 'schedule'))
      return { ok: false, message: '안내를 이어서 일정을 다시 확인해 주세요.' };
    if (clock !== undefined) {
      const failure = scheduleService().setConfirmationTime(key, clock);
      if (failure) return failure;
    }
    if (addCalendar && !practice) {
      const draft = scheduleService().pendingCalendarDraft(key);
      if (draft) {
        const connected = calendarForPrompt();
        const selection = scheduleSelection;
        if (!connected || settingsMode || prompt.isMinimized() || selection?.key !== key || selection.session !== appPanelSession)
          return calendarReconfirmation;
        return connected.saveTimed(`schedule-${key}`,
          { kind: 'timed', title: draft.content, at: draft.dueAt, timeZone: draft.timeZone }, selection.observed,
          () => scheduleService().confirm(key));
      }
    }
    const reply = scheduleService().confirm(key);
    if (reply.ok && childPractice) childGuide?.saved(key);
    else if (reply.ok && practice) guide?.registered(key, 'schedule');
    return reply;
  };
  handle('schedule:confirm', false, 2, confirmSchedule);
  handle('schedule:confirm-time', false, 3, (key, clock, addCalendar) => confirmSchedule(key, addCalendar, clock ?? ''));
  const calendarSettingsForPrompt = () => settingsMode && !prompt.isMinimized() ? calendarForPrompt() : undefined;
  handle('apple-calendar:state', false, 0, () => calendarSettingsForPrompt()?.state() ?? null);
  handle('apple-calendar:introduction', false, 0, () => canOfferIntroduction()
    ? calendarForPrompt()?.claimIntroduction(calendar?.child() === true) ?? false : false);
  handle('apple-calendar:connect', false, 1, provider => calendarSettingsForPrompt()?.connect(provider) ?? { message: '캘린더 연결을 열 수 없어요.' });
  handle('apple-calendar:select', false, 3, async (token, index, confirmed) => {
    const service = calendarSettingsForPrompt();
    if (!service || !await service.select(id(token), index, confirmed)) return null;
    const target = service.selection();
    return target && { provider: target.provider, name: target.name };
  });
  handle('apple-calendar:done-choosing', false, 0, () => calendar?.service.doneChoosing());
  handle('apple-calendar:disconnect', false, 0, () => calendarSettingsForPrompt()?.disconnect() ?? false);
  handle('apple-calendar:answer', false, 2, (token, add) => calendarForPrompt()?.answer(id(token), add) ?? { message: '할 일은 펫에 저장했어요.' });
  const deliveryKey = (key: unknown) => {
    if (typeof key !== 'string' || !/^(?:task|schedule)-[\w-]{1,80}$/.test(key)) throw new Error('INVALID_DELIVERY_KEY');
    return key;
  };
  handle('apple-calendar:retry', false, 1, key =>
    calendarSettingsForPrompt()?.retry(deliveryKey(key)) ?? { message: '캘린더 요청을 다시 열 수 없어요.', calendarIssue: true });
  handle('apple-calendar:forget', false, 1, key => calendarSettingsForPrompt()?.forget(deliveryKey(key)));
  handle('schedule:discard', false, 0, () => { discardTimerDrafts(); scheduleSelection = undefined; schedules?.discard(); });
  handle('schedule:cancel', false, 1, value => scheduleService().cancel(id(value)));
  handle('schedule:ack', false, 1, value => scheduleService().acknowledge(id(value)));
  handlers.push('schedule:displayed');
  ipcMain.handle('schedule:displayed', (event, ...args: unknown[]) => {
    if (!valid(event, true) || args.length !== 1) throw new Error('PROMPT_REQUEST_DENIED');
    const value = id(args[0]);
    const owner = event.sender === prompt.webContents ? prompt : notice;
    if (owner.isVisible() && !owner.isMinimized()) scheduleService().displayed(value);
  });
  function notifyResultShown() {
    if (assistant && !assistant.card.isDestroyed()) assistant.card.webContents.send('onboarding:result-shown');
  }
  if (assistant) {
    const accept = (event: IpcMainInvokeEvent) => valid(event) ||
      (!assistant.card.isDestroyed() && event.sender === assistant.card.webContents &&
        event.senderFrame === assistant.card.webContents.mainFrame && event.senderFrame?.url === pathToFileURL(assistant.cardPage).href);
    handlers.push('assistant:read', 'assistant:action', 'assistant:submit-timer', 'assistant:snack');
    ipcMain.handle('assistant:read', (event, ...args: unknown[]) => {
      if (!accept(event) || args.length) throw new Error('PANEL_REQUEST_DENIED');
      return assistant.api.read().then(state => {
        if (valid(event)) {
          trackListedSchedule(state);
          return { ...state, canLinkPreparation: assistant.canLinkPreparation?.() === true };
        }
        return state;
      });
    });
    assistant.card.on('show', notifyResultShown);
    handlers.push('onboarding:proposal-viewed');
    ipcMain.handle('onboarding:proposal-viewed', async (event, ...args: unknown[]) => {
      if (!accept(event) || event.sender !== assistant.card.webContents || args.length !== 2) return false;
      const visible = () => !assistant.card.isDestroyed() && assistant.card.isVisible() && !assistant.card.isMinimized();
      if (!visible() || !childGuide?.needsExplanation('move')) return false;
      const key = id(args[0]);
      const { card } = await assistant.api.read();
      return Boolean(visible() && accept(event) && card?.proposal && !card.completed && card.id === key && card.round === args[1] &&
        childGuide.showExplanation('move'));
    });
    ipcMain.handle('assistant:action', async (event, ...args: unknown[]) => {
      if (!accept(event) || args.length !== 1) throw new Error('PANEL_REQUEST_DENIED');
      const action = panelAction(args[0]);
      if (action.type === 'reopen-pages') {
        if (assistant.card.isDestroyed() || event.sender !== assistant.card.webContents ||
            !assistant.card.isVisible() || assistant.card.isMinimized()) throw new Error('PANEL_REQUEST_DENIED');
        return assistant.api.action(action);
      }
      if (!valid(event) && !['done', 'later', 'undo', 'cancel', 'move', 'move-check', 'decline-proposal'].includes(action.type)) throw new Error('PANEL_REQUEST_DENIED');
      if ((action.type.startsWith('repeat-time-') || action.type === 'repeat-weekly-preview') && !prompt.isVisible())
        throw new Error('PANEL_REQUEST_DENIED');
      const reply = await assistant.api.action(action);
      if (['cancel', 'restart', 'ack', 'move', 'move-check'].includes(action.type) && isGuideId(action.id))
        guide?.itemChanged(action.id);
      return reply;
    });
    ipcMain.handle('assistant:submit-timer', async (event, ...args: unknown[]) => {
      if (!valid(event) || args.length !== 4 || typeof args[1] !== 'string' || args[1].length > 500 || typeof args[3] !== 'boolean') throw new Error('PANEL_REQUEST_DENIED');
      namedTimers.discard();
      const key = requestId(args[0]);
      if (!isGuideId(key)) return assistant.api.submitTimer(key, args[1], menuMode(args[2]), args[3]);
      if (!guide?.accepts(key, 'timer')) return { ok: false, message: '안내에서 타이머 체험을 먼저 시작해 주세요.' };
      const parsed = parseTimerInput(args[1]);
      if (!parsed || parsed.durationMs > 60_000)
        return { ok: false, message: '1분 이내로 부탁해 주세요. 예를 들어 「차 10초 타이머」라고 적을 수 있어요.' };
      // The normal default does not replace an existing pinned timer.
      const reply = await assistant.api.submitTimer(key, args[1], 'default', false);
      if (reply.ok) guide.registered(key, 'timer');
      return reply;
    });
    handlers.push('assistant:edit-preview', 'assistant:edit-apply');
    ipcMain.handle('assistant:edit-preview', (event, ...args: unknown[]) => {
      if (!valid(event) || args.length !== 2 || typeof args[1] !== 'string' || args[1].length > 500) throw new Error('PANEL_REQUEST_DENIED');
      return assistant.api.editPreview(requestId(args[0]), args[1]);
    });
    ipcMain.handle('assistant:edit-apply', (event, ...args: unknown[]) => {
      if (!valid(event) || args.length !== 2 || !Array.isArray(args[1]) || args[1].length > 50 || !args[1].every(key => typeof key === 'string' && key.length <= 120)) throw new Error('PANEL_REQUEST_DENIED');
      return assistant.api.applyEdit(requestId(args[0]), args[1] as string[]);
    });
    ipcMain.handle('assistant:snack', (event, ...args: unknown[]) => {
      if (!valid(event) || args.length) throw new Error('PANEL_REQUEST_DENIED');
      return assistant.api.snack();
    });
    const tasks = assistant.tasks;
    if (tasks) {
      const taskHandle = (name: string, count: number, callback: (...args: unknown[]) => unknown) => {
        handlers.push(name);
        ipcMain.handle(name,(event,...args: unknown[])=>{
          if (!valid(event) || args.length!==count || args.some(a=>typeof a!=='string'||a.length>500)) throw new Error('PANEL_REQUEST_DENIED');
          try { return callback(...args); } catch { throw new Error('TASK_ACTION_FAILED'); }
        });
      };
      let practice: { token: string; id: string } | undefined;
      let editedTask: string | undefined;
      let taskSelection: { token: string; observed: CalendarSelection | null } | undefined;
      taskHandle('task:ask',2,(text, value)=>{
        practice = undefined; editedTask = undefined; taskSelection = undefined;
        const key = value ? id(value) : undefined;
        if (key && !babyGuide?.accepts(key)) {
          tasks.discard();
          return { kind: 'message', message: '안내에서 할 일 체험을 먼저 시작해 주세요.', error: true };
        }
        const directive = calendarDirective(String(text).trim());
        if (!key && timedScheduleRegistration(directive.text)) {
          tasks.discard();
          return { kind: 'schedule' };
        }
        const reply = tasks.ask(directive.text, key);
        if (reply?.kind !== 'confirm') return reply;
        if (key) practice = { id: key, token: reply.token };
        const connected = !key && !directive.excluded ? calendarForPrompt() : undefined;
        if (!connected) return reply;
        const observed = connected.selection();
        taskSelection = { token: reply.token, observed };
        return observed ? { ...reply, calendarTarget: observed.name } : reply;
      });
      taskHandle('task:prepare',3,(value,action,date)=>{
        practice = undefined; taskSelection = undefined;
        editedTask = id(value);
        return tasks.prepare(value,action,date);
      });
      taskHandle('task:confirm',1,token=>{
        if (practice && practice.token === token && !babyGuide?.accepts(practice.id)) {
          tasks.discard();
          practice = undefined;
          return { ok: false, message: '안내를 이어서 할 일을 다시 확인해 주세요.' };
        }
        const connected = calendarForPrompt();
        const selection = taskSelection?.token === token ? taskSelection : undefined;
        if (selection && (!connected || !connected.selectionMatches(selection.observed))) return calendarReconfirmation;
        const { created, ...reply } = tasks.confirm(token);
        if (!reply.ok) return reply;
        const taskId = practice?.id ?? editedTask;
        const offer = created && selection
          ? connected?.offerTask(`task-${created.id}`, { kind: 'all-day', title: created.text, date: created.date }, selection.observed)
          : undefined;
        practice = undefined; editedTask = undefined; taskSelection = undefined;
        if (taskId) babyGuide?.taskChanged(taskId);
        return offer ? { ...reply, ...offer } : reply;
      });
      taskHandle('task:complete',1,value=>{
        const reply = tasks.complete(value);
        if (reply.ok) babyGuide?.taskChanged(id(value));
        return reply;
      });
      if (tasks.addCheck && tasks.completeCheck) {
        const hidden = { ok: false, message: '할 일 목록을 다시 열어 주세요.' };
        taskHandle('task:check-add', 2, (value, text) =>
          prompt.isVisible() && !prompt.isMinimized() ? tasks.addCheck!(id(value), text as string) : hidden);
        taskHandle('task:check-complete', 2, (value, check) =>
          prompt.isVisible() && !prompt.isMinimized() ? tasks.completeCheck!(id(value), id(check)) : hidden);
      }
      const preparation = assistant.preparation;
      if (preparation) {
        const available = () => prompt.isVisible() && !prompt.isMinimized();
        taskHandle('task:preparation-links', 1, value => available() ? preparation.links(id(value)) : null);
        taskHandle('task:preparation-link', 3, (value, expected, schedule) =>
          available() ? preparation.setLink(id(value), String(expected), String(schedule)) :
            { ok: false, message: '할 일 목록을 다시 열어 주세요.' });
      }
      taskHandle('task:discard',0,()=>{ practice = undefined; editedTask = undefined; taskSelection = undefined; tasks.discard(); });
    }
    const linkTarget = (kind: unknown, value: unknown): PageTarget => {
      if (kind !== 'alarm' && kind !== 'reminder' && kind !== 'task') throw new Error('INVALID_LINK_TARGET');
      return { kind, id: id(value) };
    };
    const pages = assistant.pages;
    if (pages) {
      const readPage = (item: PageTarget): PageDetails => {
        try { return pages.read(item); }
        catch { return { ok: false, message: '페이지 연결을 읽지 못했어요. 다시 시도해 주세요.' }; }
      };
      handle('page:read', false, 2, (kind, value) => readPage(linkTarget(kind, value)));
      handle('page:save', false, 4, (kind, value, url, autoOpen) => {
        const item = linkTarget(kind, value);
        try {
          if (autoOpen !== undefined && (typeof autoOpen !== 'boolean' || !prompt.isVisible() || prompt.isMinimized()))
            return { ok: false, message: '목록에서 이 항목을 다시 확인해 주세요.' };
          const reply = pages.save(item, url, autoOpen);
          if (item.kind === 'task' && reply.ok) babyGuide?.taskChanged(item.id);
          return reply;
        }
        catch { return { ok: false, message: '페이지 연결을 저장하지 못했어요. 다시 시도해 주세요.' }; }
      });
      handle('page:open', false, 2, async (kind, value) => {
        const item = linkTarget(kind, value);
        const reply = readPage(item);
        if (!reply.ok) return reply;
        const url = normalizePageUrl(reply.url);
        if (!url) return { ok: false, message: '연결된 웹페이지가 없어요. 목록에서 페이지 연결을 확인해 주세요.' };
        try {
          await shell.openExternal(url);
          if (item.kind === 'task') babyGuide?.pageRequested(item.id, url);
          return { ok: true, message: '기본 브라우저에 페이지 열기를 요청했어요.' };
        } catch { return { ok: false, message: '페이지를 열지 못했어요. 기본 브라우저를 확인하고 다시 시도해 주세요.' }; }
      });
    }
    let appActionRunning = false;
    const linkUnavailable = { ok: false as const, message: '목록에서 이 항목을 다시 확인해 주세요.' };
    const linkBusy = { ok: false as const, message: '진행 중인 연결 작업을 먼저 마쳐 주세요.' };
    const linkSession = () => {
      const session = appPanelSession;
      return () => !disposed && !prompt.isDestroyed() && prompt.isVisible() && !prompt.isMinimized() && appPanelSession === session;
    };
    const bundles = assistant.bundles;
    if (bundles && process.platform === 'darwin') {
      for (const [action, count] of [['read', 2], ['add-web', 4], ['auto-open', 4], ['choose-app', 4], ['remove', 4], ['open', 2]] as const) {
        handle(`bundle-link:${action}`, false, count, async (kind, value, revision, payload) => {
          const target = linkTarget(kind, value);
          const isCurrent = linkSession();
          if (!isCurrent() || isGuideId(target.id)) return linkUnavailable;
          if (appActionRunning) return linkBusy;
          appActionRunning = true;
          try {
            const current = bundles.readBundle(target);
            if (!current) return linkUnavailable;
            if (action === 'read') return current.details;
            const unchanged = () => {
              try { return isCurrent() && bundles.readBundle(target)?.details.revision === current.details.revision; }
              catch { return false; }
            };
            if (action === 'open') {
              return await openBundleLinks(current.links, unchanged,
                { resolveApp: resolveInstalledApp, openApp: appPath => shell.openPath(appPath), openWeb: url => shell.openExternal(url) });
            }
            if (current.details.revision !== revision) return { ok: false, message: '연결 목록이 바뀌었어요. 다시 확인해 주세요.' };
            if (action === 'add-web') return bundles.changeBundle(target, revision, { web: payload });
            if (action === 'auto-open') return bundles.changeBundle(target, revision, { autoOpen: payload });
            if (action === 'remove') {
              return await removeBundleLink(current, payload, async label => {
                const confirmation = await dialog.showMessageBox(prompt, {
                  type: 'question', message: '반복 일정의 모든 회차에서 이 앱 연결을 해제할까요?',
                  detail: `연결된 앱 · ${label}`,
                  buttons: ['취소', '모든 회차에서 해제'], defaultId: 0, cancelId: 0, noLink: true,
                });
                return confirmation.response === 1;
              }, unchanged, index => bundles.changeBundle(target, revision, { remove: index }));
            }
            const replacing = payload !== null;
            if (replacing && (typeof payload !== 'number' || !Number.isInteger(payload) || current.links[payload]?.kind !== 'app'))
              return linkUnavailable;
            if (!replacing && current.links.length >= BUNDLE_LINK_LIMIT)
              return { ok: false, message: `최대 ${BUNDLE_LINK_LIMIT}개까지 연결할 수 있어요.` };
            const picked = await dialog.showOpenDialog(prompt, {
              title: replacing ? '연결할 앱 변경' : '연결할 앱 선택', defaultPath: '/Applications', buttonLabel: replacing ? '변경' : '연결',
              ...(current.details.repeated ? { message: '이 앱은 반복 일정의 모든 회차에 연결돼요.' } : {}),
              filters: [{ name: 'macOS 앱', extensions: ['app'] }], properties: ['openFile'],
            });
            if (!isCurrent()) return linkUnavailable;
            if (picked.canceled) return { ok: false, cancelled: true, message: '' };
            const selected = picked.filePaths.length === 1 ? await resolveInstalledApp(picked.filePaths[0]) : null;
            if (!isCurrent()) return linkUnavailable;
            if (!selected?.stillAtPath()) return { ok: false, message: '설치된 Mac 앱 하나를 골라 주세요.' };
            const { path, bundleId, signer } = selected;
            return bundles.changeBundle(target, revision, {
              app: JSON.stringify({ path, bundleId, signer, version: randomUUID() }),
              replace: typeof payload === 'number' ? payload : undefined,
            });
          } catch {
            return { ok: false, message: '연결을 처리하지 못했어요. 다시 시도해 주세요.' };
          } finally { appActionRunning = false; }
        });
      }
    }
    const apps = assistant.apps;
    if (apps && process.platform === 'darwin') {
      const unavailable = linkUnavailable;
      for (const action of ['choose', 'remove', 'open'] as const) {
        handle(`app-link:${action}`, false, 2, async (kind, value): Promise<AppLinkReply> => {
          const item = linkTarget(kind, value);
          const isCurrent = linkSession();
          if (!isCurrent() || isGuideId(item.id)) return unavailable;
          if (appActionRunning) return linkBusy;
          appActionRunning = true;
          try {
            const current = apps.readApp(item);
            if (!current.ok) return current;
            if (action === 'remove') {
              if (!current.app) return unavailable;
              if (current.repeated) {
                const confirmation = await dialog.showMessageBox(prompt, {
                  type: 'question',
                  message: '반복 일정의 모든 회차에서 앱 연결을 해제할까요?',
                  detail: `연결된 앱 · ${appLinkName(current.app.path)}`,
                  buttons: ['취소', '모든 회차에서 해제'], defaultId: 0, cancelId: 0, noLink: true,
                });
                if (!isCurrent()) return unavailable;
                if (confirmation.response !== 1) return { ok: false, cancelled: true, message: '' };
              }
              return apps.saveApp(item, null, current.stored);
            }
            if (action === 'choose') {
              if (current.hasPage) return { ok: false, message: '페이지 연결을 해제한 뒤 앱을 연결해 주세요.' };
              const picked = await dialog.showOpenDialog(prompt, {
                title: current.app ? '연결할 앱 변경' : '연결할 앱 선택',
                defaultPath: '/Applications', buttonLabel: '연결',
                ...(current.repeated ? { message: '이 앱은 반복 일정의 모든 회차에 연결돼요.' } : {}),
                filters: [{ name: 'macOS 앱', extensions: ['app'] }], properties: ['openFile'],
              });
              if (!isCurrent()) return unavailable;
              if (picked.canceled) return { ok: false, cancelled: true, message: '' };
              const selection = picked.filePaths.length === 1 ? await resolveInstalledApp(picked.filePaths[0]) : null;
              if (!isCurrent()) return unavailable;
              if (!selection?.stillAtPath()) return { ok: false, message: '설치된 Mac 앱 하나를 골라 주세요.' };
              const { path, bundleId, signer } = selection;
              const stored = JSON.stringify({ path, bundleId, signer, version: randomUUID() });
              return apps.saveApp(item, stored, current.stored);
            }
            if (!current.app) return { ok: false, message: '연결된 앱이 없어요. 목록에서 앱을 연결해 주세요.' };
            if (!current.app.identity)
              return { ok: false, message: '이전 연결에서 앱 정보를 확인할 수 없어요. 앱 변경으로 다시 골라 주세요.' };
            const resolved = await resolveInstalledApp(current.app.path);
            if (!isCurrent()) return unavailable;
            if (!resolved || resolved.path !== current.app.path)
              return { ok: false, message: '연결된 앱을 찾을 수 없어요. 앱 변경으로 다시 골라 주세요.' };
            if (!sameInstalledApp(current.app.identity, resolved))
              return { ok: false, message: '연결할 때와 앱이 달라요. 앱 변경으로 다시 골라 주세요.' };
            const latest = apps.readApp(item);
            if (!latest.ok || latest.stored !== current.stored || !resolved.stillAtPath()) return unavailable;
            if (await shell.openPath(resolved.path)) return { ok: false, message: '앱을 열지 못했어요. 설치 상태를 확인해 주세요.' };
            return { ok: true, message: 'Mac에 앱 열기를 요청했어요.' };
          } catch {
            return { ok: false, message: '앱 연결을 처리하지 못했어요. 다시 시도해 주세요.' };
          } finally { appActionRunning = false; }
        });
      }
    }
    const memos = assistant.memos;
    if (memos) {
      let practiceMemo: { token: string; id: string } | undefined;
      handlers.push('memo:ask', 'memo:confirm', 'memo:remove', 'memo:discard');
      // Only a sentence no other reader takes: a date or time stays a schedule (D-091), and 타이머, snacks,
      // the baby's phrases and the suggestion switch keep their own readers.
      ipcMain.handle('memo:ask', (event, ...args: unknown[]) => {
        if (!valid(event) || args.length !== 1 || typeof args[0] !== 'string' || args[0].length > 500) throw new Error('PANEL_REQUEST_DENIED');
        const text = args[0];
        practiceMemo = undefined;
        childGuide?.memoResults([]);
        const child = childGuide?.view();
        const saving = child?.step === 'memo-save';
        const finding = child?.step === 'memo-find';
        if (saving && !child.armedId) return null;
        if (!memoCandidate(text)) return null;
        try {
          const key = saving ? child.armedId : finding ? child.targetId : null;
          const reply = memos.ask(text, key ? { kind: saving ? 'save' : 'find', id: key } : undefined);
          if (saving && key && reply?.kind === 'confirm') practiceMemo = { token: reply.token, id: key };
          if (finding && reply?.kind === 'items') childGuide?.memoResults(reply.items);
          return reply;
        } catch { throw new Error('MEMO_ACTION_FAILED'); }
      });
      ipcMain.handle('memo:confirm', (event, ...args: unknown[]) => {
        if (!valid(event) || args.length !== 1 || typeof args[0] !== 'string' || args[0].length > 80) throw new Error('PANEL_REQUEST_DENIED');
        try {
          const practice = practiceMemo?.token === args[0] ? practiceMemo : undefined;
          if (practice && !childGuide?.accepts('memo-save', practice.id)) {
            memos.discard();
            practiceMemo = undefined;
            return { ok: false, message: '안내를 이어서 메모를 다시 확인해 주세요.' };
          }
          const reply = memos.confirm(args[0]);
          if (reply.ok && practice) {
            practiceMemo = undefined;
            childGuide?.saved(practice.id);
          }
          return reply;
        } catch { throw new Error('MEMO_ACTION_FAILED'); }
      });
      ipcMain.handle('memo:remove', (event, ...args: unknown[]) => {
        if (!valid(event) || args.length !== 1 || typeof args[0] !== 'string' || !/^[\w-]{1,80}$/.test(args[0])) throw new Error('PANEL_REQUEST_DENIED');
        try { return memos.remove(args[0]); } catch { throw new Error('MEMO_ACTION_FAILED'); }
      });
      ipcMain.handle('memo:discard', (event, ...args: unknown[]) => {
        if (!valid(event) || args.length) throw new Error('PANEL_REQUEST_DENIED');
        practiceMemo = undefined;
        memos.discard();
      });
    }
    const today = assistant.today;
    let askedView: { question: string; remainingTasks?: boolean } | undefined;
    if (today) {
      handlers.push('today:ask', 'today:read');
      handle('today:morning-viewed', false, 1, token => {
        if (!prompt.isVisible() || prompt.isMinimized() || !morningView || token !== morningView.token) return false;
        const { viewed, hasTodayItems } = morningView;
        morningView = undefined;
        viewed();
        return hasTodayItems && (childGuide?.showExplanation('morning') ?? false);
      });
      // The open card re-reads with the question it was asked (내일, 이번 주, a date); closing the window forgets it.
      // The range is resolved by the controller's clock, so the smoke tests' fake time and the card agree.
      prompt.on('hide', () => { askedView = undefined; });
      ipcMain.handle('today:ask', (event, ...args: unknown[]) => {
        if (!valid(event) || args.length !== 1 || typeof args[0] !== 'string' || args[0].length > 500) throw new Error('PANEL_REQUEST_DENIED');
        morningView = undefined;
        listedTask = undefined;
        let view: typeof askedView = { question: args[0] };
        let snapshot = today(view.question);
        if (!snapshot && canUseQueryPhrases()) {
          const target = queryPhrases?.resolve(args[0]);
          if (target) {
            view = queryPhraseView(target);
            snapshot = today(view.question, view.remainingTasks);
          }
        }
        if (snapshot) {
          askedView = view;
          const active = babyGuide?.view();
          if (active?.step === 'task-list' && active.targetId &&
              [...(snapshot.today.tasks ?? []), ...(snapshot.today.overdueTasks ?? [])].some(row => row.key === `task:${active.targetId}`))
            listedTask = active.targetId;
          return snapshot.today;
        }
        const hint = todayQuestionHint(args[0]);
        return hint ? { hint } : null;
      });
      ipcMain.handle('today:read', (event, ...args: unknown[]) => {
        if (!valid(event) || args.length) throw new Error('PANEL_REQUEST_DENIED');
        const snapshot = today(askedView?.question, askedView?.remainingTasks) ?? today();
        trackListedSchedule(snapshot?.state);
        if (morningView && snapshot?.today.scope === 'today') {
          const { tasks, overdueTasks, upcoming, attention } = snapshot.today;
          morningView.hasTodayItems = Boolean(tasks?.length || overdueTasks?.length || upcoming.length || attention.length);
        }
        return snapshot && { ...snapshot, state: { ...snapshot.state, canLinkPreparation: assistant.canLinkPreparation?.() === true } };
      });
    }
  }
  const openSettings = (section: SettingsSection = 'overview'): boolean => {
    if (disposed || prompt.isDestroyed() || (!calendar?.available() && !guidance?.available())) return false;
    if (settingsMode && section === 'overview' && prompt.isVisible() && !prompt.isMinimized()) {
      prompt.focus();
      return true;
    }
    settingsMode = true;
    scheduleSelection = undefined;
    morningView = undefined;
    hideGuides();
    prompt.setTitle('누비달 · 설정');
    if (prompt.isMinimized()) prompt.restore();
    prompt.show(); prompt.focus();
    prompt.webContents.send('prompt:opened', undefined, section);
    return true;
  };
  handle('prompt:settings', false, 1, section => canOfferIntroduction() &&
    (section === 'calendar' || section === 'notifications') && openSettings(section));
  const closeInput = () => {
    settingsMode = false;
    discardTimerDrafts();
    queryPhrases?.discard();
    calendar?.service.closePrompt();
    scheduleSelection = undefined;
    schedules?.discard(); schedules?.forgetQuestion(); assistant?.memos?.discard(); assistant?.tasks?.discard();
    assistant?.discardRepeatTime?.();
    if (prompt.isFocused()) prompt.blur();
    hideGuides();
    listedTask = undefined;
    prompt.hide();
    prompt.webContents.send('prompt:closed');
  };
  handle('prompt:close', false, 0, closeInput);
  prompt.on('close', event => { if (!disposed) { event.preventDefault(); closeInput(); } });
  for (const win of [prompt, notice]) {
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', event => event.preventDefault());
    win.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    win.webContents.session.setPermissionCheckHandler(() => false);
  }
  try { await Promise.all([prompt.loadFile(page), notice.loadFile(noticePage)]); }
  catch (error) {
    disposed = true;
    calendar?.service.dispose();
    for (const channel of handlers) ipcMain.removeHandler(channel);
    assistant?.card.removeListener('show', notifyResultShown);
    prompt.destroy(); notice.destroy(); throw error;
  }
  const refresh = () => {
    if (disposed) return;
    // A broken assistant store must not prevent the other assistant's delivery.
    let rows: ReturnType<TimerService['views']> = [];
    let scheduleRows: ReturnType<ReminderService['views']> = [];
    try { rows = service.views(); } catch { /* Each panel read reports its own failure. */ }
    try { scheduleRows = schedules?.views() ?? []; } catch { /* Preserve timer delivery. */ }
    for (const win of [prompt, notice]) if (!win.isDestroyed()) win.webContents.send('timer:changed');
    for (const win of [prompt, notice]) if (!win.isDestroyed()) win.webContents.send('schedule:changed');
    // Initial native alerts never open a duplicate app popup. Baby follow-up is separate.
    prompt.webContents.send('assistant:changed');
  };
  return {
    prompt, notice, refresh, openSettings,
    // Notification results temporarily dismiss the panel and keep schedule drafts.
    hideForResult() {
      if (disposed || prompt.isDestroyed()) return;
      hideGuides();
      prompt.hide();
    },
    guideChanged() {
      if (!disposed && !prompt.isDestroyed()) prompt.webContents.send('onboarding:changed');
    },
    openGuide(stage: GuideStage, start = false) {
      const selected = stage === 'child' ? childGuide : stage === 'baby' ? babyGuide : guide;
      const alreadyOpen = Boolean(selected?.view());
      if (!alreadyOpen) {
        namedTimers.discard();
        queryPhrases?.discard();
        hideGuides();
        listedTask = undefined;
        listedSchedule = undefined;
      }
      this.open(undefined, true);
      if (!alreadyOpen) selected?.open();
      if (start && selected?.view()?.step === 'offer') selected.act('start');
    },
    open(todayView?: (() => void) | 'evening', guideRequested = false) {
      const changingMode = settingsMode;
      const opening = !prompt.isVisible() || changingMode;
      if (!opening && prompt.isFocused()) return;
      settingsMode = false;
      if (changingMode) calendar?.service.closePrompt();
      prompt.setTitle('누비달 · 앱 안내');
      // A window behind another app is still "visible". Bring the same panel
      // forward without replaying opening UI or disturbing an existing draft.
      prompt.show(); prompt.focus();
      if (opening) {
        if (typeof todayView === 'function' && assistant?.today)
          morningView = { token: ++morningSequence, viewed: todayView, hasTodayItems: false };
        if (!todayView && !guideRequested) { guide?.offer(); babyGuide?.offer(); }
        prompt.webContents.send('prompt:opened', todayView === 'evening' ? todayView : morningView?.token);
        refresh();
      }
    },
    dispose() {
      disposed = true; discardTimerDrafts(); clearTimeout(hideNotice);
      queryPhrases?.discard();
      calendar?.service.dispose();
      for (const channel of handlers) ipcMain.removeHandler(channel);
      assistant?.card.removeListener('show', notifyResultShown);
      prompt.destroy(); notice.destroy();
    },
  };
}
