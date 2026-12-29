(() => {
  const input = document.querySelector<HTMLInputElement>('#request')!;
  const form = document.querySelector<HTMLFormElement>('#timer-form')!;
  const result = document.querySelector<HTMLElement>('#result')!;
  const list = document.querySelector<HTMLElement>('#timers')!;
  const submit = document.querySelector<HTMLButtonElement>('#submit')!;
  const scheduleList = document.querySelector<HTMLElement>('#schedules')!;
  const clarification = document.querySelector<HTMLElement>('#schedule-clarification')!;
  const choices = document.querySelector<HTMLElement>('#schedule-choices')!;
  const clarificationLabel = clarification.getAttribute('aria-label')!;
  const confirmation = document.querySelector<HTMLElement>('#schedule-confirmation')!;
  const confirmationTitle = document.querySelector<HTMLElement>('#confirmation-title')!;
  const confirmButton = document.querySelector<HTMLButtonElement>('#schedule-confirm')!;
  const editButton = document.querySelector<HTMLButtonElement>('#schedule-edit')!;
  const filledRow = document.querySelector<HTMLElement>('#schedule-filled')!;
  const filledInput = document.querySelector<HTMLInputElement>('#schedule-time')!;
  const clockError = document.querySelector<HTMLElement>('#schedule-clock-error')!;
  // The child's 「기억해 줘」 board (D-091 ②): one card to confirm, one list to read or delete from.
  const memoConfirmation = document.querySelector<HTMLElement>('#memo-confirmation')!;
  const memoSave = document.querySelector<HTMLButtonElement>('#memo-save')!;
  const memoEdit = document.querySelector<HTMLButtonElement>('#memo-edit')!;
  const memoResults = document.querySelector<HTMLElement>('#memo-results')!;
  const memoItems = document.querySelector<HTMLElement>('#memo-items')!;
  let memoToken: string | undefined;
  const queryPhrases = document.querySelector<HTMLDetailsElement>('#query-phrases')!;
  const queryForm = document.querySelector<HTMLFormElement>('#query-phrase-form')!;
  const queryInput = document.querySelector<HTMLInputElement>('#query-phrase')!;
  const queryTarget = document.querySelector<HTMLSelectElement>('#query-phrase-target')!;
  const queryConfirmation = document.querySelector<HTMLElement>('#query-phrase-confirmation')!;
  const queryPreview = document.querySelector<HTMLElement>('#query-phrase-preview')!;
  const querySave = document.querySelector<HTMLButtonElement>('#query-phrase-save')!;
  const queryStatus = document.querySelector<HTMLElement>('#query-phrase-status')!;
  const queryItems = document.querySelector<HTMLUListElement>('#query-phrase-items')!;
  let queryToken: string | undefined;
  let queryFromRequest = false;
  let queryVersion = 0;
  let taskToken: string | undefined;
  const taskConfirmation=document.querySelector<HTMLElement>('#task-confirmation')!;
  const taskSave=document.querySelector<HTMLButtonElement>('#task-save')!;
  const pageEditor = document.querySelector<HTMLDialogElement>('#page-editor')!;
  const pageForm = document.querySelector<HTMLFormElement>('#page-form')!;
  const pageUrl = document.querySelector<HTMLInputElement>('#page-url')!;
  const pageScope = document.querySelector<HTMLElement>('#page-scope')!;
  const pageAutoOpen = document.querySelector<HTMLInputElement>('#page-auto-open')!;
  const pageError = document.querySelector<HTMLElement>('#page-error')!;
  const pageSave = document.querySelector<HTMLButtonElement>('#page-save')!;
  const pageRemove = document.querySelector<HTMLButtonElement>('#page-remove')!;
  const pageClose = document.querySelector<HTMLButtonElement>('#page-close')!;
  type PageTarget = import('../shared/page-link').PageTarget;
  let pageTarget: PageTarget | undefined;
  let pageTrigger: HTMLButtonElement | undefined;
  let pageBusy = false;
  type BundleDetails = import('../shared/bundle-links').BundleDetails;
  const bundleEditor = document.querySelector<HTMLDialogElement>('#bundle-editor')!;
  const bundleForm = document.querySelector<HTMLFormElement>('#bundle-form')!;
  const bundleItems = document.querySelector<HTMLUListElement>('#bundle-items')!;
  const bundleCount = document.querySelector<HTMLElement>('#bundle-count')!;
  const bundleUrl = document.querySelector<HTMLInputElement>('#bundle-url')!;
  const bundleAutoOpen = document.querySelector<HTMLInputElement>('#bundle-auto-open')!;
  const bundleStatus = document.querySelector<HTMLElement>('#bundle-status')!;
  const bundleAddWeb = document.querySelector<HTMLButtonElement>('#bundle-add-web')!;
  const bundleAddApp = document.querySelector<HTMLButtonElement>('#bundle-add-app')!;
  const bundleClose = document.querySelector<HTMLButtonElement>('#bundle-close')!;
  let bundleEdit: { target: PageTarget; details: BundleDetails; inToday: boolean } | undefined;
  let bundleBusy = false;
  type BundleOpenStatus = { message: string; error: boolean; pending: boolean };
  const bundleOpenStatuses = new Map<string, BundleOpenStatus>();
  const repeatEditor = document.querySelector<HTMLDialogElement>('#repeat-time-editor')!;
  const repeatForm = document.querySelector<HTMLFormElement>('#repeat-time-form')!;
  const repeatClock = document.querySelector<HTMLInputElement>('#repeat-time-clock')!;
  const repeatScope = document.querySelector<HTMLSelectElement>('#repeat-time-scope')!;
  const repeatDayControls = document.querySelector<HTMLElement>('#repeat-day-controls')!;
  const repeatDayPattern = document.querySelector<HTMLSelectElement>('#repeat-day-pattern')!;
  const repeatCustomDays = document.querySelector<HTMLFieldSetElement>('#repeat-custom-days')!;
  const repeatDayBoxes = Array.from(repeatCustomDays.querySelectorAll<HTMLInputElement>('input'));
  const repeatFields = document.querySelector<HTMLFieldSetElement>('#repeat-time-fields')!;
  const repeatSummary = document.querySelector<HTMLElement>('#repeat-time-summary')!;
  const repeatError = document.querySelector<HTMLElement>('#repeat-time-error')!;
  const repeatSave = document.querySelector<HTMLButtonElement>('#repeat-time-save')!;
  const repeatBack = document.querySelector<HTMLButtonElement>('#repeat-time-back')!;
  const repeatClose = document.querySelector<HTMLButtonElement>('#repeat-time-close')!;
  const listTitle = document.querySelector<HTMLElement>('#list-title')!;
  const repeatListStatus = document.querySelector<HTMLElement>('#repeat-time-list-status')!;
  type RepeatEditTarget = {
    id: string; kind: 'alarm' | 'reminder'; dueAt: number;
    weekly?: import('../shared/assistant-panel').RepeatPreview['weekly'];
  };
  let repeatEdit: (RepeatEditTarget & { token?: string; requestButton?: HTMLButtonElement }) | undefined;
  const defaultPlaceholder = input.placeholder;
  const practiceTaskPlaceholder = '예: 오늘 책 읽기 추가해 줘';
  const idleMessage = 'Enter로 보내고, Esc로 입력창을 닫을 수 있어요.';
  let composing = false;
  let submitAfterComposition = false;
  let busy = false;
  let requestId = crypto.randomUUID();
  let draftId: string | undefined;
  let calendarRequest: string | undefined;
  let session = 0;
  let refreshVersion = 0;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  type SettingsSection = import('../shared/notification-guidance').SettingsSection;
  let settingsMode = false;
  let settingsViewVersion = 0;
  let settingsIntroScreen = false;
  let settingsIntroChecking = false;
  let introduction: Exclude<SettingsSection, 'overview'> | undefined;
  const settingsHeading = document.querySelector<HTMLElement>('#settings-heading')!;
  const settingsActions = document.querySelector<HTMLElement>('#settings-actions')!;
  const settingsIntroduction = document.querySelector<HTMLElement>('#settings-introduction')!;
  const settingsIntroTitle = document.querySelector<HTMLElement>('#settings-introduction-title')!;
  const settingsIntroAccept = document.querySelector<HTMLButtonElement>('#settings-introduction-accept')!;
  const settingsIntroDecline = document.querySelector<HTMLButtonElement>('#settings-introduction-decline')!;
  const calendarConnectionResult = document.querySelector<HTMLElement>('#calendar-connection-result')!;
  const clearSettingsIntroduction = () => { introduction = undefined; settingsIntroduction.hidden = true; };

  async function offerSettingsIntroduction() {
    if (settingsMode || !settingsIntroScreen || !inputOpened || document.hidden || guide || busy ||
        input.value || draftId || taskToken || todayOpen() || settingsIntroChecking || introduction) return;
    const activeSession = session;
    const current = () => activeSession === session && inputOpened && !settingsMode && !document.hidden && !guide;
    settingsIntroChecking = true;
    try {
      const calendar = await window.appleCalendar.introduction().catch(() => false);
      if (!current()) return;
      if (!calendar && !await window.notificationGuidance.introduction().catch(() => false)) return;
      if (!current()) return;
      introduction = calendar ? 'calendar' : 'notifications';
      settingsIntroTitle.textContent = calendar ? '일정마다 선택해서 추가할 캘린더를 연결할까요?' : 'Mac 알림 설정을 확인할까요?';
      settingsIntroAccept.textContent = calendar ? '캘린더 연결' : '알림 설정 보기';
      settingsIntroDecline.textContent = calendar ? '펫에만 저장' : '나중에';
      settingsIntroduction.hidden = false;
    } finally { settingsIntroChecking = false; }
  }
  settingsIntroAccept.onclick = () => {
    const section = introduction;
    if (!section) return;
    clearSettingsIntroduction();
    settingsIntroScreen = false;
    void window.timerPanel.settings(section).catch(() => {});
  };
  settingsIntroDecline.onclick = () => {
    clearSettingsIntroduction();
    settingsIntroScreen = false;
    input.focus();
  };
  document.querySelector<HTMLButtonElement>('#settings-done')!.onclick = () => { void window.timerPanel.close(); };
  const notificationGuide = document.querySelector<HTMLDetailsElement>('#notification-guidance')!;
  const notificationSummary = document.querySelector<HTMLElement>('#notification-summary')!;
  const notificationStatus = document.querySelector<HTMLElement>('#notification-status')!;
  const notificationRecheck = document.querySelector<HTMLButtonElement>('#notification-recheck')!;
  const notificationSettings = document.querySelector<HTMLButtonElement>('#notification-settings')!;
  const notificationFeedback = document.querySelector<HTMLElement>('#notification-settings-feedback')!;
  type NotificationPermission = import('../shared/notification-guidance').NotificationPermission;
  const permissionMessages: Record<NotificationPermission, string> = {
    allowed: '마지막 확인에서 누비달 알림이 허용되어 있었어요.',
    denied: '마지막 확인에서 누비달 알림 허용이 꺼져 있었어요.',
    'not-determined': '마지막 확인에서 누비달 알림 허용 여부가 아직 정해지지 않았어요.',
    unavailable: '이 실행 환경에서 누비달 알림 허용 상태를 확인할 수 없어요.',
    error: '알림 허용 상태를 읽지 못했어요. 다시 확인하거나 시스템 설정에서 살펴보세요.',
  };
  let notificationChecked = false;
  let inputOpened = false;
  async function checkNotificationPermission(manual = false) {
    if (!settingsMode || notificationGuide.hidden || notificationRecheck.getAttribute('aria-disabled') === 'true') return;
    notificationChecked = true;
    const view = settingsViewVersion;
    notificationRecheck.setAttribute('aria-disabled', 'true');
    notificationStatus.textContent = '알림 허용 상태 확인 중…';
    const feedback = manual ? new Promise<void>(resolve => {
      // Give the pending text a frame before starting the visible hold. The
      // fallback lets the check finish if the window stops drawing frames.
      const fallback = window.setTimeout(() => {
        cancelAnimationFrame(frame);
        resolve();
      }, 400);
      let frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          window.clearTimeout(fallback);
          window.setTimeout(resolve, 300);
        });
      });
    }) : undefined;
    let permission: NotificationPermission;
    try { permission = await window.notificationGuidance.read(); }
    catch { permission = 'error'; }
    if (feedback && view === settingsViewVersion) await feedback;
    if (view !== settingsViewVersion) return;
    notificationStatus.textContent = permissionMessages[permission];
    notificationSummary.textContent = permission === 'denied' ? ' · 마지막 확인에서 꺼짐'
      : permission === 'not-determined' ? ' · 허용 여부 미결정' : '';
    notificationRecheck.removeAttribute('aria-disabled');
  }
  function closeNotificationGuide(restoreFocus = false) {
    notificationGuide.open = false;
    notificationFeedback.textContent = '';
    if (restoreFocus) notificationGuide.querySelector('summary')!.focus();
  }
  notificationGuide.ontoggle = () => {
    if (settingsMode && notificationGuide.open && !notificationChecked) void checkNotificationPermission();
  };
  notificationRecheck.onclick = () => { void checkNotificationPermission(true); };
  notificationSettings.onclick = async () => {
    if (!settingsMode || notificationSettings.getAttribute('aria-disabled') === 'true') return;
    const view = settingsViewVersion;
    notificationSettings.setAttribute('aria-disabled', 'true');
    notificationFeedback.textContent = '알림 설정 여는 중…';
    let opened = false;
    try { opened = await window.notificationGuidance.openSettings(); } catch { /* Show the manual path below. */ }
    if (view !== settingsViewVersion) return;
    notificationSettings.removeAttribute('aria-disabled');
    if (notificationGuide.open) notificationFeedback.textContent = opened
      ? '설정을 보고 돌아오면 「다시 확인」을 누르세요.'
      : '설정을 열 수 없어요. 시스템 설정의 「알림」에서 누비달을 찾아보세요.';
  };
  document.querySelector<HTMLButtonElement>('#notification-close')!.onclick = () => closeNotificationGuide(true);
  type Tone = 'idle' | 'busy' | 'done' | 'info' | 'error';
  // Soft result card (D-077): the idle tip stays plain; progress, results, guidance and errors get a tinted box.
  const message = (text: string, error = false, tone?: Tone) => {
    result.textContent = text; result.classList.toggle('error', error);
    result.dataset.tone = tone ?? (!text || text === idleMessage ? 'idle' : error ? 'error' : text.endsWith('…') ? 'busy' : 'done');
  };
  const requestMessage = (text: string, error = false, tone?: Tone) => {
    message(text, error, tone); input.setAttribute('aria-invalid', String(error));
  };
  const calendarSettings = document.querySelector<HTMLDetailsElement>('#calendar-settings')!;
  const calendarTarget = document.querySelector<HTMLElement>('#calendar-target')!;
  const calendarStatus = document.querySelector<HTMLElement>('#calendar-status')!;
  const calendarConnect = document.querySelector<HTMLButtonElement>('#calendar-connect')!;
  const calendarDisconnect = document.querySelector<HTMLButtonElement>('#calendar-disconnect')!;
  type CalendarProvider = import('../shared/apple-calendar').CalendarProvider;
  const providerPicker = document.querySelector<HTMLElement>('#calendar-provider')!;
  const chooseICloud = document.querySelector<HTMLButtonElement>('#calendar-icloud')!;
  const chooseGoogle = document.querySelector<HTMLButtonElement>('#calendar-google')!;
  const cancelProvider = document.querySelector<HTMLButtonElement>('#calendar-provider-cancel')!;
  const calendarConfirmationText = document.querySelector<HTMLElement>('#calendar-confirmation-text')!;
  let calendarProviders: CalendarProvider[] = [];
  const calendarPicker = document.querySelector<HTMLElement>('#calendar-picker')!;
  const calendarChoice = document.querySelector<HTMLSelectElement>('#calendar-choice')!;
  const calendarAcknowledgement = document.querySelector<HTMLLabelElement>('#calendar-acknowledgement')!;
  const calendarConfirmed = document.querySelector<HTMLInputElement>('#calendar-target-confirmed')!;
  const calendarSelect = document.querySelector<HTMLButtonElement>('#calendar-select')!;
  const calendarCancel = document.querySelector<HTMLButtonElement>('#calendar-cancel')!;
  const calendarPending = document.querySelector<HTMLElement>('#calendar-pending')!;
  const calendarOffer = document.querySelector<HTMLElement>('#calendar-offer')!;
  const calendarAdd = document.querySelector<HTMLButtonElement>('#calendar-add')!;
  const calendarSkip = document.querySelector<HTMLButtonElement>('#calendar-skip')!;
  const scheduleCalendar = document.querySelector<HTMLElement>('#schedule-calendar')!;
  const scheduleCalendarOption = document.querySelector<HTMLLabelElement>('#schedule-calendar-option')!;
  const scheduleAddCalendar = document.querySelector<HTMLInputElement>('#schedule-add-calendar')!;
  const scheduleCalendarName = document.querySelector<HTMLElement>('#schedule-calendar-name')!;
  let choosingCalendar: string | undefined;
  let openProvider: CalendarProvider | undefined;
  let offeredCalendar: string | undefined;
  let calendarVersion = 0;
  let calendarReadVersion = 0;

  async function refreshCalendar() {
    if (!settingsMode) return;
    const version = ++calendarReadVersion;
    const activeSession = session;
    try {
      const state = await window.appleCalendar.state();
      if (!settingsMode || activeSession !== session || version !== calendarReadVersion) return;
      calendarSettings.hidden = !state;
      if (!state) return;
      calendarProviders = state.providers;
      calendarTarget.textContent = state.target
        ? `연결된 ${state.target.provider === 'google' ? 'Google' : 'iCloud'} 캘린더 · ${state.target.name} (${state.target.source})`
        : calendarProviders.length === 1 && calendarProviders[0] === 'google' ? 'Google 캘린더를 연결할 수 있어요.' : '연결할 캘린더 서비스를 골라 주세요.';
      calendarConnect.textContent = state.target ? '다시 선택하여 연결' : '연결할 캘린더 선택';
      calendarDisconnect.hidden = !state.target;
      calendarPending.replaceChildren();
      calendarPending.hidden = !state.pending.length;
      const button = (text: string, action: () => Promise<void>) => {
        const control = document.createElement('button');
        control.type = 'button'; control.className = 'secondary'; control.textContent = text;
        control.onclick = () => { void updateCalendar(action); };
        return control;
      };
      for (const row of state.pending) {
        const item = document.createElement('li');
        const when = row.event.kind === 'all-day' ? row.event.date
          : new Intl.DateTimeFormat('ko-KR', { dateStyle: 'short', timeStyle: 'short', timeZone: row.event.timeZone }).format(row.event.at);
        item.textContent = `${row.event.title} · ${when} · ${row.targetName}`;
        const actions = document.createElement('div'); actions.className = 'actions';
        actions.append(button(row.uncertain ? '저장 여부 확인' : '추가 다시 시도', async () => {
          calendarStatus.textContent = row.uncertain ? '저장 여부를 확인하고 있어요…' : '캘린더에 다시 추가하고 있어요…';
          const outcome = await window.appleCalendar.retry(row.key);
          if (session === activeSession) calendarStatus.textContent = outcome.message;
        }), button('재시도 목록에서 빼기', async () => {
          await window.appleCalendar.forget(row.key);
          if (session === activeSession) calendarStatus.textContent = '재시도 목록에서 뺐어요.';
        }));
        item.append(actions); calendarPending.append(item);
      }
    } catch {
      if (activeSession === session) calendarStatus.textContent = '캘린더 연결 상태를 읽지 못했어요.';
    }
  }
  let calendarBusy = false;
  async function updateCalendar(action: () => Promise<void>) {
    if (calendarBusy || busy) return;
    if (draftId || taskToken) {
      calendarStatus.textContent = '지금 확인 중인 요청을 먼저 마쳐 주세요.';
      return;
    }
    calendarBusy = true;
    const activeSession = session;
    calendarSettings.setAttribute('aria-busy', 'true');
    try { await action(); }
    catch { if (session === activeSession) calendarStatus.textContent = '캘린더 요청을 처리하지 못했어요. 다시 시도해 주세요.'; }
    finally {
      calendarBusy = false; calendarSettings.removeAttribute('aria-busy');
      if (session === activeSession) await refreshCalendar();
    }
  }
  function closeCalendarPicker() {
    const wasChoosing = !calendarPicker.hidden;
    calendarVersion++; choosingCalendar = undefined; openProvider = undefined; calendarPicker.hidden = true; providerPicker.hidden = true;
    calendarChoice.replaceChildren();
    calendarConfirmed.checked = false; calendarAcknowledgement.hidden = true;
    calendarConnect.disabled = false;
    if (wasChoosing) void window.appleCalendar.doneChoosing().catch(() => {});
  }
  calendarConnect.onclick = () => {
    if (busy || calendarBusy || calendarConnect.disabled || !calendarPicker.hidden) return;
    if (calendarProviders.length === 1) { void openCalendarProvider(calendarProviders[0]); return; }
    calendarStatus.textContent = '';
    chooseICloud.hidden = !calendarProviders.includes('icloud');
    chooseGoogle.hidden = !calendarProviders.includes('google');
    providerPicker.hidden = false;
    (chooseICloud.hidden ? chooseGoogle : chooseICloud).focus();
  };
  chooseICloud.onclick = () => { void openCalendarProvider('icloud'); };
  chooseGoogle.onclick = () => { void openCalendarProvider('google'); };
  cancelProvider.onclick = () => { closeCalendarPicker(); calendarConnect.focus(); };
  async function openCalendarProvider(provider: CalendarProvider) {
    if (!calendarProviders.includes(provider) || busy || calendarBusy) return;
    closeCalendarPicker();
    const version = calendarVersion;
    openProvider = provider;
    calendarConnectionResult.textContent = '';
    calendarStatus.textContent = provider === 'google'
      ? '브라우저에서 Google 계정 연결을 마치고 이 창으로 돌아와 주세요.'
      : '연결할 캘린더를 확인하고 있어요…';
    calendarCancel.textContent = '연결 중단';
    calendarChoice.hidden = true; calendarSelect.hidden = true; calendarPicker.hidden = false;
    calendarConnect.disabled = true;
    calendarCancel.focus();
    try {
      const request = window.appleCalendar.connect(provider);
      void refreshCalendar();
      const response = await request;
      if (version !== calendarVersion || !calendarSettings.open) return;
      if ('message' in response) {
        calendarStatus.textContent = response.message; closeCalendarPicker(); calendarConnect.focus(); return;
      }
      choosingCalendar = response.token;
      calendarConfirmationText.textContent = provider === 'icloud'
        ? 'Apple 캘린더 앱에서 선택한 캘린더가 iCloud 계정에 속하는 것을 확인했어요.'
        : '표시된 Google 계정과 캘린더를 확인했어요.';
      const prompt = new Option('캘린더를 골라 주세요', '', true, true); prompt.disabled = true;
      calendarChoice.replaceChildren(prompt, ...response.calendars.map((entry, index) =>
        new Option(`${entry.name} (${entry.source})`, String(index))));
      calendarStatus.textContent = '';
      calendarChoice.hidden = false; calendarSelect.hidden = false; calendarSelect.disabled = true;
      calendarCancel.textContent = '선택 취소';
      calendarChoice.focus();
    } catch {
      if (version === calendarVersion) {
        calendarStatus.textContent = '캘린더 목록을 열지 못했어요.'; closeCalendarPicker(); calendarConnect.focus();
      }
    } finally { if (version === calendarVersion) calendarConnect.disabled = false; }
  }
  calendarChoice.onchange = () => {
    calendarConfirmed.checked = false;
    calendarAcknowledgement.hidden = calendarChoice.value === '';
    calendarSelect.disabled = true;
  };
  calendarConfirmed.onchange = () => { calendarSelect.disabled = calendarChoice.value === '' || !calendarConfirmed.checked; };
  calendarCancel.onclick = () => {
    closeCalendarPicker(); calendarStatus.textContent = '캘린더 선택을 닫았어요.'; calendarConnect.focus();
  };
  calendarSelect.onclick = () => {
    const token = choosingCalendar, index = calendarChoice.value;
    if (!token || index === '' || !calendarConfirmed.checked) return;
    const version = calendarVersion;
    void updateCalendar(async () => {
      const target = await window.appleCalendar.select(token, Number(index), true);
      if (version !== calendarVersion) return;
      closeCalendarPicker();
      if (target) {
        const provider = target.provider === 'google' ? 'Google' : 'iCloud';
        calendarConnectionResult.textContent = `${provider} 캘린더 「${target.name}」에 연결했어요.`;
        calendarSettings.open = false;
        calendarSettings.querySelector('summary')?.focus();
      } else {
        calendarStatus.textContent = '캘린더를 연결할 수 없어요. 계정과 캘린더를 다시 확인해 주세요.';
        calendarConnect.focus();
      }
    });
  };
  calendarDisconnect.onclick = () => {
    const activeSession = session;
    void updateCalendar(async () => {
      const disconnected = await window.appleCalendar.disconnect();
      if (session !== activeSession) return;
      if (!disconnected) {
        calendarStatus.textContent = '캘린더 저장 중에는 연결을 끌 수 없어요. 잠시 뒤 다시 시도해 주세요.';
        return;
      }
      closeCalendarPicker(); clearCalendarOffer(); calendarConnect.focus();
      calendarConnectionResult.textContent = '';
      calendarStatus.textContent = '캘린더 연결과 대기 중인 추가 요청을 끊었어요.';
    });
  };
  calendarSettings.ontoggle = () => {
    if (calendarSettings.open) void refreshCalendar();
    else closeCalendarPicker();
  };
  function clearCalendarOffer(decline = false) {
    const token = offeredCalendar;
    offeredCalendar = undefined; calendarOffer.hidden = true;
    if (decline && token) void window.appleCalendar.answer(token, false).catch(() => {});
  }
  async function answerCalendar(add: boolean) {
    const token = offeredCalendar;
    if (busy || !token) return;
    const activeSession = session;
    clearCalendarOffer(); setBusy(true);
    try {
      const reply = await window.appleCalendar.answer(token, add);
      if (session === activeSession) displayCalendarReply(reply);
    } catch {
      if (session === activeSession) displayCalendarReply({ message: '할 일은 저장했어요. 캘린더 추가 여부를 확인하지 못했어요.', calendarIssue: true });
    } finally { if (session === activeSession) { setBusy(false); input.focus(); } }
  }
  calendarAdd.onclick = () => { void answerCalendar(true); };
  calendarSkip.onclick = () => { void answerCalendar(false); };
  function displayCalendarReply(reply: import('../shared/apple-calendar').CalendarReply, error = false) {
    requestMessage(reply.message, error || reply.calendarIssue === true);
    if (reply.calendarIssue && settingsMode) void refreshCalendar();
  }
  let closeGeneration = 0;
  let savedResult: string | undefined;
  const cancelAutoClose = () => {
    closeGeneration++;
    clearTimeout(closeTimer); closeTimer = undefined;
    if (savedResult !== undefined) requestMessage(savedResult);
  };
  function startAutoClose(text: string) {
    if (guide) { requestMessage(text); return; }
    cancelAutoClose();
    savedResult = text;
    const deadline = performance.now() + 8000;
    const generation = closeGeneration;
    const activeSession = session;
    const update = () => {
      if (generation !== closeGeneration || activeSession !== session) return;
      const remaining = Math.max(0, deadline - performance.now());
      if (remaining === 0) {
        if (!composing && !busy && !draftId && input.value === '') void close();
        else cancelAutoClose();
        return;
      }
      requestMessage(`${text} ${Math.ceil(remaining / 1000)}초 뒤 입력창이 닫힙니다.`);
      closeTimer = setTimeout(update, Math.max(1, Math.ceil(remaining % 1000 || 1000)));
    };
    update();
  }
  function setBusy(value: boolean) {
    busy = value; input.disabled = value; submit.disabled = value;
    confirmButton.disabled = value; editButton.disabled = value; filledInput.disabled = value; memoSave.disabled = value; memoEdit.disabled = value; taskSave.disabled=value;
    scheduleAddCalendar.disabled = value;
    document.querySelector<HTMLButtonElement>('#task-edit')!.disabled=value;
    form.setAttribute('aria-busy', String(value));
    submit.textContent = value ? '처리 중…' : '보내기';
  }
  /** A choice button re-submits the sentence with the chosen words inserted (AM/PM, tomorrow). */
  let chosenAIText: string | undefined;
  function choiceButton(choice: { label: string; input: string }, understoodText?: string) {
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'secondary'; button.textContent = choice.label;
    button.onclick = () => {
      if (busy) return;
      input.value = choice.input;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      chosenAIText = understoodText;
      form.requestSubmit(submit);
    };
    return button;
  }
  function appendEditListButton() {
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'secondary'; button.textContent = '진행 중 목록 보기';
    button.onclick = () => listTitle.focus();
    choices.append(button);
    clarification.hidden = false;
  }
  const aiUnderstood = document.querySelector<HTMLElement>('#ai-understood')!;
  let draftTimer: 'named' | 'ai' | undefined;
  const scheduleTimeNote = document.querySelector<HTMLElement>('#schedule-time-note')!;
  function discardDraft(keepCalendarRequest = false) {
    if (draftTimer) { pinReplacement = undefined; pinPanel.hidden = true; }
    draftTimer = undefined;
    confirmationTitle.textContent = '이 내용으로 등록할까요?';
    confirmButton.textContent = '이 내용으로 등록';
    editButton.textContent = '수정하기';
    aiUnderstood.hidden = true; aiUnderstood.textContent = '';
    if (!keepCalendarRequest) calendarRequest = undefined;
    draftId = undefined; confirmation.hidden = true; clarification.hidden = true; choices.replaceChildren();
    scheduleAddCalendar.checked = false;
    scheduleCalendarOption.hidden = scheduleCalendar.hidden = true;
    clarification.setAttribute('aria-label', clarificationLabel);
    filledRow.hidden = true;
    if (memoToken) { memoToken = undefined; void window.memoPanel.discard().catch(() => {}); }
    memoConfirmation.hidden = true;
    if (taskToken) { taskToken=undefined; void window.taskPanel.discard().catch(()=>{}); }
    practiceTaskDraft = false;
    taskConfirmation.hidden=true;
    void window.schedulePanel.discard().catch(() => {});
  }
  function discardQueryDraft(always = false) {
    if (queryToken || always) void window.queryPhrasePanel.discard().catch(() => {});
    queryToken = undefined;
    queryFromRequest = false;
    queryPreview.textContent = '';
    queryConfirmation.hidden = true;
  }
  function showQueryConfirmation(reply: Extract<import('../shared/query-phrase').QueryPhraseReply, { kind: 'confirm' }>,
    fromRequest = false) {
    queryToken = reply.token;
    queryFromRequest = fromRequest;
    queryPreview.textContent = `「${reply.item.phrase}」이라고 하면 「${reply.item.target}」을 보여드릴게요.`;
    queryConfirmation.hidden = false;
    queryStatus.textContent = '';
  }
  function clearQueryPhrases(discardPending = false) {
    queryVersion++;
    discardQueryDraft(discardPending);
    queryInput.value = '';
    queryTarget.value = '';
    queryItems.replaceChildren();
    queryStatus.textContent = '';
  }
  async function queryAction(run: () => Promise<import('../shared/query-phrase').QueryPhraseReply>,
    loadingList = false) {
    if ((busy && !loadingList) || !queryPhrases.open || queryPhrases.hidden) return;
    const activeSession = session;
    const version = ++queryVersion;
    if (!loadingList) {
      setBusy(true);
      queryPhrases.inert = true;
    }
    queryStatus.textContent = '확인하고 있어요…';
    let focus: HTMLElement | undefined;
    try {
      const reply = await run();
      if (session !== activeSession || version !== queryVersion || !queryPhrases.open || queryPhrases.hidden) return;
      if (reply.kind === 'error') { queryStatus.textContent = reply.message; return; }
      if (reply.kind === 'confirm') {
        showQueryConfirmation(reply);
        focus = querySave;
        return;
      }
      const saved = !loadingList && Boolean(queryToken);
      if (saved) {
        if (queryFromRequest) { input.value = ''; requestId = crypto.randomUUID(); }
        queryToken = undefined; discardQueryDraft();
        queryInput.value = '';
        queryTarget.value = '';
        requestMessage('가르친 말을 저장했어요. 부탁 입력칸에 그 표현을 보내 보세요.', false, 'info');
      }
      queryStatus.textContent = reply.message ?? (reply.items.length ? '' : '아직 가르친 말이 없어요.');
      queryItems.replaceChildren(...reply.items.map(({ phrase, target }) => {
        const row = document.createElement('li');
        const label = document.createElement('span');
        label.textContent = `「${phrase}」 → ${target}`;
        const remove = document.createElement('button');
        remove.type = 'button'; remove.className = 'secondary'; remove.textContent = '지우기';
        remove.setAttribute('aria-label', `「${phrase}」 지우기`);
        const actions = document.createElement('div');
        actions.className = 'actions';
        remove.onclick = () => {
          if (busy) return;
          const confirm = document.createElement('button');
          confirm.type = 'button'; confirm.textContent = '이 표현 지우기';
          confirm.setAttribute('aria-label', `「${phrase}」 정말 지우기`);
          confirm.onclick = () => { discardQueryDraft(); void queryAction(() => window.queryPhrasePanel.remove(phrase, target)); };
          const cancel = document.createElement('button');
          cancel.type = 'button'; cancel.className = 'secondary'; cancel.textContent = '그대로 두기';
          cancel.onclick = () => { actions.replaceChildren(remove); remove.focus(); };
          actions.replaceChildren(confirm, cancel); cancel.focus();
        };
        actions.append(remove); row.append(label, actions);
        return row;
      }));
      if (!loadingList) focus = saved ? input : queryInput;
    } catch {
      if (session === activeSession && version === queryVersion && queryPhrases.open)
        queryStatus.textContent = '가르친 말을 처리하지 못했어요. 다시 시도해 주세요.';
    } finally {
      if (!loadingList) {
        queryPhrases.inert = false;
        if (session === activeSession) setBusy(false);
        if (session === activeSession && version === queryVersion) focus?.focus();
      }
    }
  }
  queryPhrases.ontoggle = () => {
    if (!queryPhrases.open) clearQueryPhrases(true);
    else if (!queryToken) { cancelAutoClose(); void queryAction(() => window.queryPhrasePanel.list(), true); }
  };
  queryForm.oninput = () => { cancelAutoClose(); discardQueryDraft(); };
  queryForm.onsubmit = event => {
    event.preventDefault();
    if (busy) return;
    discardQueryDraft();
    void queryAction(() => window.queryPhrasePanel.preview(queryInput.value, queryTarget.value));
  };
  querySave.onclick = () => {
    const token = queryToken;
    if (token) void queryAction(() => window.queryPhrasePanel.confirm(token));
  };
  document.querySelector<HTMLButtonElement>('#query-phrase-back')!.onclick = () => {
    if (busy) return;
    const back = queryFromRequest ? input : queryInput;
    discardQueryDraft();
    back.focus();
  };
  function resetInput() {
    chosenAIText = undefined;
    session++; cancelAutoClose(); discardDraft();
    const wasQueryOpen = queryPhrases.open;
    queryPhrases.open = false; clearQueryPhrases(wasQueryOpen);
    clearCalendarOffer(); closeCalendarPicker(); calendarSettings.open = false; calendarStatus.textContent = '';
    closePageEditor();
    closeBundleEditor();
    bundleOpenStatuses.clear();
    for (const controls of document.querySelectorAll<HTMLElement>('[data-bundle-item]')) paintBundleOpen(controls);
    closeRepeatEditor();
    repeatListStatus.textContent = '';
    savedResult = undefined;
    input.value = ''; requestId = crypto.randomUUID(); composing = false;
    submitAfterComposition = false;
    pinReplacement = undefined; pinPanel.hidden = true; input.placeholder = defaultPlaceholder; hideMemos();
    setBusy(false); requestMessage(idleMessage);
  }
  type GuideView = import('../shared/onboarding').GuideView;
  type GuideAction = import('../shared/onboarding').GuideAction;
  const guidePanel = document.querySelector<HTMLElement>('#egg-guide')!;
  const guideTitle = document.querySelector<HTMLElement>('#egg-guide-title')!;
  const guideText = document.querySelector<HTMLElement>('#egg-guide-text')!;
  const guideStep = document.querySelector<HTMLElement>('#egg-guide-step')!;
  const guideActions = document.querySelector<HTMLElement>('#egg-guide-actions')!;
  const guideError = document.querySelector<HTMLElement>('#egg-guide-error')!;
  let guide: GuideView | null = null;
  let guideVersion = 0;
  let guideBusy = false;
  let practiceTaskDraft = false;

  async function guideAction(action: GuideAction, id?: string) {
    if (busy || guideBusy) return;
    guideBusy = true;
    const focused = document.activeElement;
    try {
      await window.onboarding.act(action, id);
      await readGuide();
      if (action === 'listed' && guide?.step === 'cancel') {
        const cancel = document.querySelector<HTMLButtonElement>('[data-guide-target] [data-cancel-item]');
        cancel?.focus();
      } else if (action === 'arm' && guide?.armedId) {
        if (guide.stage !== 'egg') requestMessage(idleMessage);
        input.focus();
      } else if (action === 'pause' || action === 'later') input.focus();
      else if (guide?.stage === 'baby' && focusGuideTask()) return;
      else if (guide?.stage === 'child' && guide.step === 'memo-find') input.focus();
      else if (focused instanceof HTMLElement && !focused.isConnected && guide) guideTitle.focus({ preventScroll: true });
    } catch { guideError.textContent = '안내를 확인하지 못했어요. 잠시 뒤 다시 시도해 주세요.'; }
    finally { guideBusy = false; }
  }

  function guideButton(label: string, action: GuideAction, primary = false): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    if (!primary) button.className = 'secondary';
    button.onclick = () => { void guideAction(action); };
    return button;
  }

  function updateRequestPlaceholder() {
    const examples: Partial<Record<GuideView['step'], string>> = {
      task: practiceTaskPlaceholder,
      'child-time': '예: 내일 책 반납 알려 줘',
      'memo-save': '예: 주차 B2 기억해 줘',
      'memo-find': '예: 주차 어디였지?',
    };
    input.placeholder = guide ? examples[guide.step] ?? defaultPlaceholder : defaultPlaceholder;
  }
  function renderGuide() {
    const main = guidePanel.parentElement!;
    guidePanel.hidden = !guide;
    main.toggleAttribute('data-guide-intro', guide?.step === 'intro');
    main.toggleAttribute('data-guide-timer', guide?.step === 'timer' && Boolean(guide.armedId));
    main.toggleAttribute('data-baby-guide', guide?.stage === 'baby');
    updateRequestPlaceholder();
    if (!guide) return;
    guideTitle.textContent = '알 사용 안내';
    guideStep.hidden = true;
    guideActions.replaceChildren();
    guideError.textContent = guide.message ?? '';
    const show = (title: string, text: string, step?: string) => {
      guideTitle.textContent = title;
      guideText.textContent = text;
      guideStep.hidden = !step;
      guideStep.textContent = step ?? '';
    };
    const add = (label: string, action: GuideAction, primary = false) => guideActions.append(guideButton(label, action, primary));

    if (guide.stage === 'child') {
      switch (guide.step) {
        case 'offer':
          show('어린이 사용 안내', '시각이 빠진 부탁을 등록하고, 작은 메모 하나를 기억하고 찾아봐요.');
          add('안내 시작', 'start', true);
          add('나중에', 'later');
          return;
        case 'child-time':
          show('시각을 빼고 일정 부탁하기', guide.armedId
            ? '「내일 책 반납 알려 줘」처럼 적어 보세요. 제안 시각을 그대로 쓰거나 바꿔서 등록할 수 있어요.'
            : '날짜만 부탁하면 시각을 제안해요. 등록하기 전에 날짜와 시각을 확인할 수 있어요.');
          if (!guide.armedId) add('일정 체험 시작', 'arm', true);
          break;
        case 'child-list': {
          show('등록한 일정과 시각 확인', '목록에서 체험 일정의 제목과 시각을 보고 「같은 일정을 찾았어요」를 눌러 주세요.');
          const open = document.createElement('button');
          open.type = 'button'; open.textContent = '체험 일정 보기';
          open.onclick = async () => {
            await refresh();
            const found = document.querySelector<HTMLButtonElement>('[data-child-schedule] button[data-guide-next]');
            if (found) { found.scrollIntoView({ block: 'center' }); found.focus(); }
            else await guideAction('retry');
          };
          guideActions.append(open);
          break;
        }
        case 'memo-save':
          show('작은 메모 부탁하기', guide.armedId
            ? '「주차 B2 기억해 줘」처럼 적고, 확인 화면에서 「기억하기」를 눌러 주세요.'
            : '짧은 메모를 이 Mac에 저장해 두고 나중에 다시 물어볼 수 있어요.');
          if (!guide.armedId) add('기억 체험 시작', 'arm', true);
          break;
        case 'memo-find':
          show('기억한 메모 다시 묻기', '「주차 어디였지?」처럼 기억한 내용을 물어보고, 같은 메모가 나오면 「같은 메모를 찾았어요」를 눌러 주세요.');
          break;
        case 'memo-choice':
          show('체험 메모 어떻게 할까요?', `「${guide.memoText ?? ''}」 메모를 그대로 두거나 지울 수 있어요.`);
          add('그대로 두기', 'keep', true);
          add('체험 메모 지우기', 'delete-memo');
          break;
        case 'memo-delete':
          show('체험 메모 지우기', `「${guide.memoText ?? ''}」 메모를 지울까요?`);
          add('정말 지우기', 'clean', true);
          add('그대로 두기', 'keep');
          break;
        case 'finished':
        case 'skipped':
          show(guide.step === 'finished' ? '어린이 안내를 마쳤어요' : '어린이 안내를 건너뛰었어요',
            guide.memoOutcome === 'removed' ? '체험 메모를 지웠어요. 기억 목록에서 사라졌어요.'
              : guide.memoOutcome === 'kept' ? '체험 메모를 그대로 두었어요. 다시 물으면 찾을 수 있어요.'
              : '저장한 체험 항목은 그대로 남아요. 메뉴 막대에서 안내를 다시 볼 수 있어요.');
          add('다시 보기', 'start', true);
          add('닫기', 'later');
          return;
      }
      if (guide.message) add('다시 확인', 'retry');
      add('잠시 쉬기', 'pause');
      add('건너뛰기', 'skip');
      return;
    }
    if (guide.stage === 'baby') {
      switch (guide.step) {
        case 'offer':
          show('아기와 할 일을 관리해 볼까요?', '오늘 할 일 하나를 등록하는 것부터 시작해요.');
          add('안내 시작', 'start', true);
          add('나중에', 'later');
          return;
        case 'task':
          show('오늘 할 일 부탁하기', guide.armedId
            ? '「오늘 책 읽기 추가해 줘」처럼 적고 보내세요. 아기가 알아들은 내용을 확인하면 저장할 수 있어요.'
            : '이 체험에서는 오늘 할 일 하나를 실제로 등록해요. 시각 없는 할 일은 알림 없이 목록에 남아요.', '1 / 5');
          if (!guide.armedId) add('할 일 체험 시작', 'arm', true);
          break;
        case 'task-list':
          show('목록에서 체험 할 일 찾기', '목록에서 방금 등록한 할 일을 찾아 표시된 내용과 날짜를 확인하세요.', '2 / 5');
          break;
        case 'page-link':
          show('할 일에 웹페이지 연결하기', '방금 찾은 할 일의 「페이지 연결」을 누르고, 열어 볼 웹주소 하나를 저장하세요.', '3 / 5');
          break;
        case 'page-open':
          show('연결한 웹페이지 열기', guide.pageRequested
            ? '브라우저에서 페이지가 열렸다면 돌아와 「페이지가 열렸어요」를 누르세요.'
            : '체험 할 일의 「페이지 열기」를 눌러 브라우저에서 확인하세요.', '4 / 5');
          break;
        case 'task-complete':
          show('체험 할 일 완료하기', '체험 할 일의 「완료」를 누르세요.', '5 / 5');
          break;
        case 'cleanup':
          show('여기서 안내 마치기', guide.canClean ? '체험 할 일을 취소하거나 목록에 그대로 둘 수 있어요.' : '메뉴 막대에서 아기 안내를 다시 볼 수 있어요.');
          if (guide.canClean) add('체험 할 일 취소', 'clean', true);
          add(guide.canClean ? '그대로 두기' : '안내 마치기', 'keep', !guide.canClean);
          if (guide.message) add('다시 확인', 'retry');
          add('나중에 정하기', 'pause');
          return;
        case 'finished':
        case 'skipped':
          show(guide.step === 'finished' ? '아기 안내를 마쳤어요' : '아기 안내를 건너뛰었어요',
            guide.step === 'finished' ? '체험 할 일이 완료되어 「오늘 한 일」에 표시돼요.' : '메뉴 막대에서 아기 안내를 다시 볼 수 있어요.');
          add('안내 다시 보기', 'start', true);
          add('안내 닫기', 'pause');
          return;
      }
      if (guide.targetId && guide.step !== 'task') {
        const listButton = document.createElement('button');
        listButton.id = 'guide-open-tasks';
        listButton.type = 'button';
        listButton.textContent = '할 일 목록 열기';
        listButton.onclick = () => {
          if (busy || guideBusy) return;
          const date = new Date();
          const today = `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
          input.value = guide?.taskDate && guide.taskDate > today ? `${guide.taskDate} 할 일` : '오늘 할 일';
          input.dispatchEvent(new Event('input', { bubbles: true }));
          form.requestSubmit(submit);
        };
        guideActions.append(listButton);
      }
      if (guide.message) add('다시 확인', 'retry');
      add('나중에 이어하기', 'pause');
      add('안내 건너뛰기', 'skip');
      return;
    }

    switch (guide.step) {
      case 'offer':
        show('알이 할 수 있는 일을 해볼까요?', '타이머를 부탁하고, 알람이나 리마인더를 목록에서 확인해 볼 수 있어요.');
        add('안내 시작', 'start', true);
        add('나중에', 'later');
        return;
      case 'intro': {
        show('알에게 부탁하기', '알에게 타이머·알람·리마인더를 부탁할 수 있어요. 입력창을 열어 볼까요?');
        const open = guideButton('입력창 열기', 'input-ready', true);
        open.onclick = () => {
          if (guideBusy || busy) return;
          main.removeAttribute('data-guide-intro');
          input.focus();
          if (!document.hidden && input.getClientRects().length && document.activeElement === input) void guideAction('input-ready');
          else main.setAttribute('data-guide-intro', '');
        };
        guideActions.append(open);
        break;
      }
      case 'timer':
        show('짧은 타이머 부탁하기', guide.armedId
          ? '아래 입력란에 「차 10초 타이머」처럼 1분 이내의 타이머를 적고 보내세요.'
          : '이 체험에서는 실제 타이머를 등록해요. 준비되면 짧은 타이머를 직접 부탁해 보세요.', '1 / 4');
        if (!guide.armedId) add('타이머 체험 시작', 'arm', true);
        break;
      case 'waiting':
        show('타이머가 끝나면 알림 보기', guide.timerUnavailable
          ? '배너가 보이지 않았다면 다시 해보거나 여기서 안내를 멈출 수 있어요. 집중 모드나 방해금지 중에는 배너나 소리가 제한될 수 있어요.'
          : guide.timerEnded
            ? '타이머가 끝났어요. 시스템 알림을 눌렀거나 알림을 봤다면 확인해 주세요.'
            : '타이머가 등록됐어요. 시간이 끝나면 누비달 시스템 알림이 나타나는지 확인하세요.', '1 / 4');
        if (guide.timerEnded && !guide.timerUnavailable) add('시스템 알림을 봤어요', 'seen', true);
        if (guide.timerEnded || guide.timerUnavailable) add('타이머 다시 해보기', 'retry');
        break;
      case 'schedule':
        show('알람 또는 리마인더 부탁하기', guide.armedId
          ? '아래에 「내일 오후 3시에 물 마시기 리마인더해줘」처럼 적으세요. 표시된 시각과 내용을 확인한 뒤 등록하세요.'
          : '알람은 약속한 시각을 알려주고, 리마인더는 그때 할 일을 상기시켜요. 한 번만 울리는 실제 알림을 하나 등록해 볼까요?', '2 / 4');
        if (!guide.armedId) add('알림 체험 시작', 'arm', true);
        break;
      case 'list':
        show('목록에서 체험 알림 확인하기', '입력창 아래 목록에서 「체험 항목」의 시각과 내용을 확인하고 「이 항목을 찾았어요」를 누르세요.', '3 / 4');
        break;
      case 'cancel':
        show('체험 알림 취소하기', '목록에서 방금 확인한 「체험 항목」의 「취소」를 눌러 주세요.', '4 / 4');
        break;
      case 'cleanup':
        show(guide.skipped ? '여기서 안내 마치기' : '체험 알림이 취소됐어요',
          guide.canClean ? '아직 목록에 남은 체험 항목을 취소하거나 계속 둘 수 있어요.' : '이 안내는 메뉴 막대에서 다시 볼 수 있어요.');
        if (guide.canClean) {
          add('남은 체험 항목 취소', 'clean', true);
          add('그대로 두기', 'keep');
        } else add('안내 마치기', 'keep', true);
        add('나중에 정하기', 'pause');
        return;
      case 'finished':
      case 'skipped':
        show(guide.step === 'finished' ? '알 안내를 마쳤어요' : '알 안내를 건너뛰었어요',
          '메뉴 막대에서 알 안내를 다시 볼 수 있어요.');
        add('안내 다시 보기', 'start', true);
        add('안내 닫기', 'pause');
        return;
    }
    add('나중에 이어하기', 'pause');
    add('안내 건너뛰기', 'skip');
  }

  async function readGuide() {
    const version = ++guideVersion;
    const next = await window.onboarding.read();
    if (version !== guideVersion || JSON.stringify(next) === JSON.stringify(guide)) return;
    const previous = guide;
    guide = next;
    if (next?.stage === 'baby' && previous?.stage !== 'baby') {
      closeNotificationGuide();
    }
    if (previous?.armedId && previous.armedId !== guide?.armedId && !busy &&
        (draftId === previous.armedId || practiceTaskDraft)) discardDraft();
    if (previous?.stage === 'child' && previous.step === 'memo-save' && next?.step !== 'memo-save' && !busy) discardDraft();
    if (previous?.stage === 'child' && next?.step !== previous.step && next?.step !== 'memo-choice' &&
        next?.step !== 'memo-delete') hideMemos();
    if (next?.stage === 'baby' && next.step === 'task-list' && previous?.step !== 'task-list') hideToday();
    if (guide) cancelAutoClose();
    renderGuide();
    if (previous?.stage !== next?.stage || previous?.step !== next?.step ||
        previous?.targetId !== next?.targetId || previous?.pageRequested !== next?.pageRequested) {
      await refresh();
      if (next?.step === 'intro' || next?.step === 'cleanup') guideTitle.focus();
      if (guide === next && next?.stage === 'child' && previous?.step !== next.step) {
        if (next.step === 'memo-find') input.focus();
        else { guideTitle.focus({ preventScroll: true }); guidePanel.scrollIntoView({ block: 'nearest' }); }
      }
      if (guide === next && next?.stage === 'baby') {
        if (next.step === 'offer' || next.step === 'finished' || next.step === 'skipped') guideTitle.focus();
        else if (next.step === 'task-list') document.querySelector<HTMLButtonElement>('#guide-open-tasks')?.focus();
        else if (next.step === 'page-link' || next.step === 'page-open' || next.step === 'task-complete') {
          if (!focusGuideTask()) document.querySelector<HTMLButtonElement>('#guide-open-tasks')?.focus();
        }
      }
    }
  }
  function focusGuideTask(): boolean {
    const next = document.querySelector<HTMLButtonElement>('#today-groups [data-guide-next]');
    next?.focus();
    return Boolean(next);
  }
  const menu = document.querySelector<HTMLSelectElement>('#timer-menu')!;
  const pinPanel = document.querySelector<HTMLElement>('#pin-confirmation')!;
  let pinReplacement: (() => Promise<void>) | undefined;
  let state: import('../shared/assistant-panel').AssistantPanelState | undefined;
  let signature = '';
  const systemLabels: Record<string, string> = {
    'not-requested': '시스템 알림 미요청', requested: '시스템 전달 결과 대기',
    shown: '시스템 표시 신호 수신', failed: '시스템 알림 실패',
    unsupported: '시스템 알림 미지원', unknown: '시스템 전달 결과 불명확',
  };
  const duration = (ms: number) => {
    const seconds = Math.max(0, Math.ceil(ms / 1000));
    const hours = Math.floor(seconds / 3600);
    return (hours ? `${hours}:` : '') + `${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
  };
  const scheduleTime = (row: { localDateTime: string; timeZone: string; utcOffsetMinutes: number }) =>
    `${row.localDateTime} · ${row.timeZone}`;
  function askPin(replace: () => Promise<void>) { pinReplacement = replace; pinPanel.hidden = false; cancelAutoClose(); pinPanel.scrollIntoView({ block: 'nearest' }); }
  document.querySelector<HTMLButtonElement>('#pin-replace')!.onclick = () => {
    const run = pinReplacement; pinReplacement = undefined; pinPanel.hidden = true;
    if (run) void run();
  };
  document.querySelector<HTMLButtonElement>('#pin-keep')!.onclick = () => { pinReplacement = undefined; pinPanel.hidden = true; };
  async function perform(action: import('../shared/assistant-panel').PanelAction) {
    cancelAutoClose(); savedResult = undefined;
    try {
      const reply = await window.assistantPanel.action(action);
      message(reply.message, !reply.ok);
      if (reply.needsPinConfirmation && action.type === 'menu') askPin(() => perform({ ...action, replace: true }));
      await refresh();
    } catch { message('변경을 저장하지 못했어요. 다시 확인해 주세요.', true); }
  }
  // While the today card is open, one snapshot read feeds both the list and the card (no second per-second read).
  const todayOpen = () => document.querySelector<HTMLElement>('#today-summary')?.hidden === false;
  let todayGeneration = 0;
  let todayClosedGeneration = 0;
  let requestedOccurrence: string | undefined;
  let occurrenceFeedback = '';
  const scheduleArticles = new Map<string, HTMLElement>();
  let highlightedOccurrence: HTMLElement | undefined;
  function focusOccurrence(article: HTMLElement, scroll = true) {
    highlightedOccurrence?.removeAttribute('data-summary-focus');
    article.focus({ preventScroll: true });
    highlightedOccurrence = article;
    article.dataset.summaryFocus = '';
    if (scroll) article.scrollIntoView({ block: 'start' });
  }
  function occurrenceUnavailable(readFailed: boolean) {
    highlightedOccurrence?.removeAttribute('data-summary-focus');
    highlightedOccurrence = undefined;
    occurrenceFeedback = readFailed ? '알림 목록을 확인하지 못했어요. 잠시 뒤 다시 시도해 주세요.'
      : '이 알림 회차가 바뀌었거나 목록에서 사라졌어요.';
    message(occurrenceFeedback, false, 'info');
    (todayOpen() ? todayTitle : input).focus({ preventScroll: true });
    result.scrollIntoView({ block: 'nearest' });
  }
  async function readListAndToday() {
    if (todayOpen()) {
      try { return await window.todayPanel.read(); } catch { /* Fall back to the plain list read. */ }
    }
    return { state: await window.assistantPanel.read(), today: undefined };
  }
  async function refresh() {
    const version = ++refreshVersion;
    let occurrence: string | undefined;
    try {
      const todayAt = todayGeneration;
      const { state: next, today } = await readListAndToday();
      if (version !== refreshVersion) return;
      occurrence = requestedOccurrence;
      requestedOccurrence = undefined;
      state = next;
      // Rebuilding the list would detach the editor and cancel an in-progress IME composition.
      const editingTask = document.activeElement?.closest('#today-groups .task-checklist form:not([hidden]), #today-groups .task-actions[data-preparation-editor]');
      if (today && todayAt === todayGeneration && todayOpen() && !editingTask) showToday(today);
      const warning=document.querySelector<HTMLElement>('#list-warning');
      if(warning) {warning.textContent=next.warning ?? '';warning.hidden=!next.warning;}
      document.querySelector<HTMLElement>('#baby-examples')!.hidden = next.stage !== 'baby';
      document.querySelector<HTMLElement>('#named-timer-example')!.hidden = next.stage !== 'baby';
      queryPhrases.hidden = !next.canTeachPhrases || !!guide;
      if (queryPhrases.hidden) queryPhrases.open = false;
      const nextSignature = JSON.stringify({ stage: next.stage, canBundleLinks: next.canBundleLinks, guideStep: guide?.step, targetId: guide?.targetId, items: next.items.map(({ remainingMs, ...item }) => item) });
      if (signature !== nextSignature) {
        const focusedArticle = document.activeElement as HTMLElement | null;
        const focusedKey = focusedArticle?.dataset.occurrence;
        const focusedList = focusedArticle?.parentElement;
        signature = nextSignature; list.replaceChildren(); scheduleList.replaceChildren();
        highlightedOccurrence = undefined;
        scheduleArticles.clear();
        const sorted = [...next.items].sort((a, b) => {
          if (a.status === 'paused' && b.status !== 'paused') return 1;
          if (b.status === 'paused' && a.status !== 'paused') return -1;
          return a.dueAt - b.dueAt || a.id.localeCompare(b.id);
        });
        for (const row of sorted) {
          const item = document.createElement('article'); item.className = 'timer';
          const title = document.createElement('strong'); title.textContent = row.title;
          const detail = document.createElement('p'); detail.className = 'detail';
          const kind = row.kind === 'timer' ? '타이머' : row.kind === 'alarm' ? '알람' : '리마인더';
          detail.textContent = `${kind} · ${row.status === 'paused' ? '일시정지' : row.status === 'pending' ? '예정 ' + new Date(row.dueAt).toLocaleString('ko-KR') : row.acknowledged ? '알림 확인됨 · 일 결과 대기' : '시간 지남 · 미확인'}`;
          if (row.recurrence) detail.textContent = `↻ ${row.recurrence.label} · ${row.repeatPreview ? kind : detail.textContent}`;
          if(row.status==='due' && row.reason==='recovered') detail.textContent+=' · 재시작 후 복원';
          if(row.status==='due' && row.reason==='late') detail.textContent+=' · 늦게 확인됨';
          if (row.occurrenceKey) {
            item.tabIndex = -1;
            item.dataset.occurrence = row.occurrenceKey;
            item.onblur = () => { delete item.dataset.summaryFocus; };
            item.setAttribute('aria-label', `${row.title} · ${detail.textContent}`);
            scheduleArticles.set(row.occurrenceKey, item);
          }
          const remaining = document.createElement('span'); remaining.className = 'remaining';
          remaining.dataset.item = `${row.kind}:${row.id}`;
          const delivery = document.createElement('p'); delivery.className = 'detail';
          if (row.status === 'due') delivery.textContent = systemLabels[row.delivery] ?? '';
          const actions = document.createElement('div'); actions.className = 'actions';
          const button = (label: string, type: 'ack' | 'cancel' | 'pause' | 'resume' | 'restart' | 'stop-repeat') => {
            const node = document.createElement('button'); node.type = 'button'; node.className = 'secondary'; node.textContent = label;
            if (type === 'cancel') node.dataset.cancelItem = '';
            node.onclick = async () => { node.disabled = true;
              await perform(type === 'stop-repeat' ? { type, id: row.id, kind: row.kind, recurrenceId: row.recurrence!.id } : { type, id: row.id, kind: row.kind });
              if (node.isConnected) node.disabled = false; };
            actions.append(node);
          };
          const matchedGuideSchedule = row.id === guide?.targetId && (guide.step === 'list' || guide.step === 'cancel');
          if (matchedGuideSchedule) {
            item.dataset.guideTarget = '';
            const badge = document.createElement('p');
            badge.className = 'detail';
            badge.textContent = '체험 항목';
            item.append(badge);
            if (guide?.step === 'list') {
              const found = guideButton('이 항목을 찾았어요', 'listed', true);
              found.onclick = () => {
                if (!document.hidden && item.isConnected && item.getClientRects().length) void guideAction('listed', row.id);
              };
              actions.append(found);
            }
          }
          const matchedChildSchedule = guide?.stage === 'child' && guide.step === 'child-list' &&
            row.id === guide.targetId && row.kind !== 'timer' && row.dueAt === guide.scheduleAt;
          if (matchedChildSchedule) {
            item.dataset.childSchedule = '';
            detail.textContent = `${kind} · 체험 시각 ${new Date(row.dueAt).toLocaleString('ko-KR')}`;
            const found = guideButton('같은 일정을 찾았어요', 'listed', true);
            found.dataset.guideNext = '';
            found.onclick = () => {
              if (!document.hidden && item.isConnected && item.getClientRects().length) void guideAction('listed', row.id);
            };
            actions.append(found);
          }
          if (row.status === 'due') button(next.stage === 'baby' ? '결과 알려주기' : '알림 확인', 'ack');
          if (row.kind === 'timer') {
            if (row.timerState === 'pending') button('일시정지', 'pause');
            if (row.timerState === 'paused') button('계속', 'resume');
            button('처음부터', 'restart');
            if (row.timerState === 'pending' || row.timerState === 'paused') {
              const select = document.createElement('select'); select.setAttribute('aria-label', `${row.title} 메뉴바 표시`);
              for (const [value, label] of [['default', '3분 전부터 표시'], ['pinned', '고정'], ['hidden', '표시 안 함']]) {
                const option = document.createElement('option'); option.value = value; option.textContent = label; select.append(option);
              }
              select.value = row.menu ?? 'default';
              select.onchange = () => { void perform({ type: 'menu', kind: row.kind, id: row.id, mode: select.value as import('../shared/assistant-panel').TimerMenu }); select.value = row.menu ?? 'default'; };
              item.append(select);
            }
          }
          // A repeat occurrence that has not rung yet offers "this time only"; one that already rang (waiting for its
          // reminder) is cancelled like any past item. Both can stop the repeat. One-time items keep plain cancel.
          if (row.recurrence && row.status === 'pending' && !row.reminderPending) button('이번만 건너뛰기', 'cancel');
          else if (!matchedChildSchedule && !(matchedGuideSchedule && guide?.step === 'list')) button('취소', 'cancel');
          if (row.recurrence && row.status === 'pending') button('반복 그만', 'stop-repeat');
          item.prepend(title, detail, remaining, delivery);
          if (row.repeatPreview) item.append(renderRepeatPreview(row.repeatPreview));
          item.append(actions);
          if (row.canChangeRepeatTime && row.kind !== 'timer') {
            const weekly = row.repeatPreview?.weekly;
            const edit = document.createElement('button');
            edit.type = 'button'; edit.className = 'secondary'; edit.textContent = weekly ? '반복 변경' : '시각 변경';
            edit.setAttribute('aria-label', `${row.title} ${weekly ? '반복 변경' : '반복 알림 시각 변경'}`);
            edit.dataset.repeatTime = `${row.kind}:${row.id}`;
            const feedback = document.createElement('p');
            feedback.className = 'detail repeat-time-feedback';
            feedback.setAttribute('role', 'status');
            edit.onclick = () => {
              if (row.kind !== 'timer') openRepeatEditor({ id: row.id, kind: row.kind, dueAt: row.dueAt, weekly }, row.title);
            };
            actions.prepend(edit);
            item.append(feedback);
          }
          if (next.stage === 'baby' && row.kind !== 'timer' && !matchedChildSchedule) addLinkActions(item, row.kind, row.id, row.title, row);
          (row.status === 'due' ? scheduleList : list).append(item);
        }
        if (!list.childElementCount) list.textContent = '진행 중인 일정이 없어요.';
        if (!scheduleList.childElementCount) scheduleList.textContent = '확인할 알림이 없어요.';
        if (focusedKey) {
          const replacement = scheduleArticles.get(focusedKey);
          if (replacement) {
            let movedOffscreen = false;
            if (replacement.parentElement !== focusedList) {
              const { top, bottom } = replacement.firstElementChild!.getBoundingClientRect();
              movedOffscreen = top < 0 || bottom > window.innerHeight;
            }
            focusOccurrence(replacement, movedOffscreen);
          } else if (todayOpen()) todayTitle.focus();
          else listTitle.focus({ preventScroll: true });
        }
      }
      for (const span of document.querySelectorAll<HTMLElement>('[data-item]')) {
        const row = next.items.find(item => `${item.kind}:${item.id}` === span.dataset.item);
        span.textContent = row && row.kind === 'timer' && row.status !== 'due' ? `남은 시간 ${duration(row.remainingMs)}` : '';
      }
      if (repeatEdit && !repeatSave.disabled && !next.warning) {
        const { id, kind, dueAt } = repeatEdit;
        if (!next.items.some(row => row.id === id && row.kind === kind && row.dueAt === dueAt && row.canChangeRepeatTime)) {
          returnToRepeatList('회차가 바뀌었거나 시간이 지났어요. 목록에서 다시 열어 주세요.');
        }
      }
      if (occurrence) {
        const article = scheduleArticles.get(occurrence);
        if (article && !next.warning) focusOccurrence(article);
        else occurrenceUnavailable(Boolean(next.warning));
      }
    } catch {
      if (version !== refreshVersion) return;
      if (occurrence || requestedOccurrence) {
        requestedOccurrence = undefined;
        occurrenceUnavailable(true);
      } else message('목록을 읽지 못했어요. 잠시 후 다시 확인해 주세요.', true);
    }
  }
  function renderRepeatPreview({ dates, timeZone }: import('../shared/assistant-panel').RepeatPreview): HTMLElement {
    const section = document.createElement('section');
    section.className = 'repeat-preview';
    const heading = document.createElement('p');
    heading.textContent = `다음 회차 · 기기 시간대 (${timeZone})`;
    const list = document.createElement('ol');
    const format = new Intl.DateTimeFormat('ko-KR', {
      timeZone, year: 'numeric', month: 'long', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    });
    for (const [index, instant] of dates.entries()) {
      const entry = document.createElement('li');
      const time = document.createElement('time');
      time.dateTime = new Date(instant).toISOString();
      time.textContent = format.format(instant);
      if (index === 0) entry.append('이번 회차 · ');
      entry.append(time);
      list.append(entry);
    }
    section.append(heading, list);
    if (dates.length < 3) {
      const unavailable = document.createElement('div');
      unavailable.className = 'detail';
      unavailable.textContent = '이후 회차를 모두 미리 볼 수 없어요.';
      section.append(unavailable);
    }
    return section;
  }
  const refreshSchedules = refresh;
  function openRepeatEditor(target: RepeatEditTarget, title: string, clock = '', requestButton?: HTMLButtonElement, detail?: string) {
    if (repeatEditor.open) return;
    cancelAutoClose(); savedResult = undefined;
    repeatEdit = { ...target, requestButton };
    repeatListStatus.textContent = '';
    const feedback = repeatListButton(target)?.closest('article')?.querySelector('.repeat-time-feedback');
    if (feedback) feedback.textContent = '';
    const time = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeStyle: 'short' }).format(target.dueAt);
    document.querySelector('#repeat-time-item')!.textContent = `${title} · ${detail ?? `이번 회차 ${time}`}`;
    repeatForm.reset();
    repeatClock.value = clock || target.weekly?.clock || '';
    document.querySelector('#repeat-time-title')!.textContent = target.weekly ? '반복 변경' : '반복 알림 시각 변경';
    if (target.weekly) {
      repeatScope.value = 'series';
      const active = [...target.weekly.days].sort().join('');
      repeatDayPattern.value = Array.from(repeatDayPattern.options).some(option => option.value === active) ? active : 'custom';
      for (const box of repeatDayBoxes) box.checked = active.includes(box.value);
      repeatCustomDays.hidden = repeatDayPattern.value !== 'custom';
    }
    repeatDayControls.hidden = !target.weekly;
    renderRepeatEditor();
    repeatEditor.showModal();
    (requestButton ? repeatScope : repeatClock).focus();
  }
  function repeatListButton({ kind, id }: RepeatEditTarget) {
    return Array.from(document.querySelectorAll<HTMLButtonElement>('[data-repeat-time]'))
      .find(button => button.dataset.repeatTime === `${kind}:${id}`);
  }
  repeatScope.onchange = () => { repeatDayControls.hidden = !repeatEdit?.weekly || repeatScope.value !== 'series'; };
  repeatDayPattern.onchange = () => {
    const preset = repeatDayPattern.value;
    repeatCustomDays.hidden = preset !== 'custom';
    if (preset !== 'custom') for (const box of repeatDayBoxes) box.checked = preset.includes(box.value);
  };
  function renderRepeatEditor(summary = '', error = '', waiting = false) {
    const confirm = Boolean(repeatEdit?.token);
    repeatFields.hidden = confirm; repeatFields.disabled = waiting || confirm;
    repeatSummary.hidden = !confirm; repeatSummary.textContent = summary;
    repeatError.textContent = error;
    repeatSave.disabled = repeatBack.disabled = repeatClose.disabled = waiting;
    repeatSave.textContent = confirm ? '변경 저장' : '변경';
    repeatBack.hidden = !confirm;
    repeatForm.setAttribute('aria-busy', String(waiting));
  }
  function discardRepeatPreview() {
    if (!repeatEdit?.token) return;
    const { id, kind, token } = repeatEdit;
    repeatEdit.token = undefined;
    void window.assistantPanel.action({ type: 'repeat-time-discard', id, kind, token }).catch(() => {});
  }
  function closeRepeatEditor(restoreFocus = false, feedback = '') {
    const edit = repeatEdit;
    discardRepeatPreview();
    repeatEdit = undefined;
    if (repeatEditor.open) repeatEditor.close();
    if (restoreFocus && edit) {
      if (edit.requestButton) {
        if (feedback) {
          clarification.hidden = true; choices.replaceChildren();
          input.value = ''; requestId = crypto.randomUUID();
          requestMessage(feedback); input.focus();
        } else (edit.requestButton.isConnected ? edit.requestButton : input).focus();
        return;
      }
      const replacement = repeatListButton(edit);
      (replacement ?? input).focus();
      if (feedback) {
        const status = replacement?.closest('article')?.querySelector('.repeat-time-feedback');
        if (status) status.textContent = feedback;
        else message(feedback);
      }
    }
  }
  function returnToRepeatList(feedback: string) {
    if (repeatEdit?.requestButton) {
      clarification.hidden = true; choices.replaceChildren();
      requestMessage('바꿀 알림을 다시 확인해 주세요.', false, 'info');
    }
    closeRepeatEditor();
    listTitle.focus();
    repeatListStatus.textContent = feedback;
  }
  repeatClose.onclick = () => closeRepeatEditor(true);
  repeatEditor.oncancel = event => {
    event.preventDefault();
    if (!repeatClose.disabled) closeRepeatEditor(true);
  };
  repeatEditor.onkeydown = event => {
    // A held Enter may outlast the preview request and land on the newly focused save button.
    if (event.key === 'Enter' && event.repeat) event.preventDefault();
  };
  repeatBack.onclick = () => {
    discardRepeatPreview();
    renderRepeatEditor();
    repeatClock.focus();
  };
  repeatForm.onsubmit = async event => {
    event.preventDefault();
    const edit = repeatEdit;
    if (!edit || repeatSave.disabled) return;
    const { id, kind, dueAt, token } = edit;
    const scope = repeatScope.value, clock = repeatClock.value.trim();
    const editWeekly = Boolean(edit.weekly) && scope === 'series';
    const days = repeatDayPattern.value === 'custom'
      ? repeatDayBoxes.filter(box => box.checked).map(box => box.value).sort().join('')
      : repeatDayPattern.value;
    if (!token && editWeekly && !days) {
      renderRepeatEditor('', '반복할 요일을 하나 이상 골라 주세요.');
      repeatDayBoxes[0].focus();
      return;
    }
    if (!token && !/^([01]\d|2[0-3]):[0-5]\d$/.test(clock)) {
      renderRepeatEditor('', '새 시각을 18:30처럼 적어 주세요.');
      repeatClock.focus();
      return;
    }
    if (!token && scope !== 'once' && scope !== 'series') {
      renderRepeatEditor('', '이번 회차만 바꿀지, 이번부터 계속 바꿀지 골라 주세요.');
      repeatScope.focus();
      return;
    }
    renderRepeatEditor(repeatSummary.textContent ?? '', '', true);
    try {
      const reply = await window.assistantPanel.action(token
        ? { type: 'repeat-time-confirm', id, kind, token }
        : editWeekly ? { type: 'repeat-weekly-preview', id, kind, dueAt, days, clock }
          : { type: 'repeat-time-preview', id, kind, dueAt, clock, scope: scope === 'once' ? 'once' : 'series' });
      if (repeatEdit !== edit) return;
      if (reply.repeatTimeStale) {
        edit.token = undefined;
        await refresh();
        if (repeatEdit === edit) returnToRepeatList(reply.message);
        return;
      }
      if (token && reply.ok) {
        edit.token = undefined;
        if (reply.repeatOccurrenceId) edit.id = reply.repeatOccurrenceId;
        await refresh();
        if (repeatEdit === edit) closeRepeatEditor(true, reply.message);
        return;
      }
      edit.token = reply.repeatTimeToken;
      renderRepeatEditor(reply.ok ? reply.message : '', reply.ok ? '' : reply.message);
      (edit.token ? repeatSave : repeatClock).focus();
    } catch {
      if (repeatEdit !== edit) return;
      discardRepeatPreview();
      renderRepeatEditor('', '변경을 확인하지 못했어요. 목록에서 다시 열어 주세요.');
      repeatClock.focus();
    }
  };
  function closePageEditor() {
    pageTarget = undefined; pageTrigger = undefined;
    if (!pageEditor.open) return;
    pageEditor.close();
    pageUrl.value = ''; pageError.textContent = ''; pageUrl.removeAttribute('aria-invalid');
    setPageBusy(false);
  }
  function cancelPageEdit() {
    if (pageBusy) return;
    const trigger = pageTrigger;
    closePageEditor();
    (trigger?.isConnected ? trigger : input).focus();
  }
  function setPageBusy(value: boolean) {
    pageBusy = value;
    for (const control of [pageUrl, pageSave, pageRemove, pageClose, pageAutoOpen]) control.disabled = value;
    pageForm.setAttribute('aria-busy', String(value));
  }
  function closeBundleEditor(restoreFocus = false) {
    const edit = bundleEdit;
    bundleEdit = undefined;
    bundleBusy = false;
    if (!bundleEditor.open) return;
    bundleEditor.close();
    bundleForm.reset();
    bundleUrl.removeAttribute('aria-invalid');
    bundleStatus.textContent = '';
    bundleItems.replaceChildren();
    if (restoreFocus && edit) {
      const key = `${edit.target.kind}:${edit.target.id}`;
      const replacement = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-bundle-manage]')).find(node =>
        node.dataset.bundleManage === key && Boolean(node.closest('#today-summary')) === edit.inToday);
      (replacement ?? input).focus();
    }
  }
  function renderBundleEditor() {
    if (!bundleEdit) return;
    const { details } = bundleEdit;
    const { limit } = details;
    document.querySelector('#bundle-item')!.textContent = details.title;
    document.querySelector<HTMLElement>('#bundle-scope')!.hidden = !details.repeated;
    bundleAutoOpen.checked = details.autoOpen ?? true;
    bundleCount.textContent = details.links.length ? `연결 ${details.links.length} / ${limit}개` : `연결된 대상이 없어요. 최대 ${limit}개까지 추가할 수 있어요.`;
    bundleItems.replaceChildren(...details.links.map((link, index) => {
      const row = document.createElement('li');
      const label = document.createElement('span');
      label.textContent = `${link.kind === 'app' ? '앱' : '웹'} · ${link.label}`;
      const remove = document.createElement('button');
      remove.type = 'button'; remove.className = 'secondary'; remove.textContent = '해제';
      remove.setAttribute('aria-label', `${link.label} 연결 해제`);
      remove.dataset.bundleRemove = String(index);
      remove.onclick = () => { void changeBundle('remove', index); };
      row.append(label);
      if (link.kind === 'app') {
        const replace = document.createElement('button');
        replace.type = 'button'; replace.className = 'secondary'; replace.textContent = '앱 변경';
        replace.dataset.bundleReplace = String(index);
        replace.setAttribute('aria-label', `${link.label} 앱 변경`);
        replace.onclick = () => { void changeBundle('replaceApp', index); };
        row.append(replace);
      }
      row.append(remove);
      return row;
    }));
    setBundleBusy(bundleBusy);
  }
  function setBundleBusy(value: boolean) {
    bundleBusy = value;
    bundleForm.setAttribute('aria-busy', String(value));
    const full = !!bundleEdit && bundleEdit.details.links.length >= bundleEdit.details.limit;
    for (const control of [bundleUrl, bundleAddWeb, bundleAddApp]) control.disabled = value || full;
    bundleClose.disabled = bundleAutoOpen.disabled = value;
    for (const control of bundleItems.querySelectorAll('button')) control.disabled = value;
  }
  async function changeBundle(action: 'addWeb' | 'chooseApp' | 'replaceApp' | 'remove' | 'autoOpen', index = 0) {
    const edit = bundleEdit;
    if (!edit || bundleBusy) return;
    setBundleBusy(true);
    bundleUrl.removeAttribute('aria-invalid');
    bundleStatus.dataset.error = 'false';
    bundleStatus.textContent = action === 'chooseApp' || action === 'replaceApp' ? '선택한 앱을 확인하는 중…' : '연결을 저장하는 중…';
    try {
      const { target, details: { revision } } = edit;
      const api = window.bundlePanel;
      const reply = action === 'addWeb' ? await api.addWeb(target, revision, bundleUrl.value)
        : action === 'autoOpen' ? await api.setAutoOpen(target, revision, bundleAutoOpen.checked)
        : action === 'remove' ? await api.remove(target, revision, index)
        : await api.chooseApp(target, revision, action === 'replaceApp' ? index : undefined);
      if (bundleEdit !== edit) return;
      if (reply.ok) {
        edit.details = reply.details;
        if (action === 'addWeb') bundleUrl.value = '';
        renderBundleEditor();
        await refresh();
      } else if (!reply.cancelled && !reply.invalidUrl) {
        const latest = await api.read(target);
        if (bundleEdit !== edit) return;
        if (latest.ok && latest.revision !== revision) {
          edit.details = latest;
          renderBundleEditor();
          await refresh();
        }
      }
      if (bundleEdit !== edit) return;
      bundleStatus.textContent = reply.message;
      bundleStatus.dataset.error = String(!reply.ok && !reply.cancelled);
      if (!reply.ok && reply.invalidUrl) bundleUrl.setAttribute('aria-invalid', 'true');
    } catch {
      if (bundleEdit !== edit) return;
      bundleStatus.dataset.error = 'true';
      bundleStatus.textContent = '연결을 확인하지 못했어요. 다시 시도해 주세요.';
    } finally {
      if (bundleEdit === edit) {
        setBundleBusy(false);
        bundleAutoOpen.checked = edit.details.autoOpen ?? true;
        const remove = bundleItems.querySelector<HTMLButtonElement>(`[data-bundle-remove="${Math.min(index, edit.details.links.length - 1)}"]`);
        const replace = bundleItems.querySelector<HTMLButtonElement>(`[data-bundle-replace="${index}"]`);
        const focus = action === 'autoOpen' ? bundleAutoOpen : action === 'chooseApp' ? bundleAddApp : action === 'replaceApp' ? replace ?? bundleUrl
          : action === 'remove' ? remove ?? bundleUrl : bundleUrl;
        (focus.disabled ? bundleClose : focus).focus();
      }
    }
  }
  bundleForm.onsubmit = event => { event.preventDefault(); void changeBundle('addWeb'); };
  bundleAutoOpen.onchange = () => { void changeBundle('autoOpen'); };
  bundleAddApp.onclick = () => { void changeBundle('chooseApp'); };
  bundleClose.onclick = () => closeBundleEditor(true);
  bundleEditor.oncancel = event => { event.preventDefault(); if (!bundleBusy) closeBundleEditor(true); };

  function paintBundleOpen(controls: HTMLElement) {
    const entry = bundleOpenStatuses.get(controls.dataset.bundleItem!);
    const feedback = controls.querySelector<HTMLElement>('[data-bundle-open-result]')!;
    const open = controls.querySelector<HTMLButtonElement>('[data-bundle-open]');
    feedback.textContent = entry?.message ?? '';
    feedback.dataset.error = String(entry?.error ?? false);
    if (open) open.disabled = entry?.pending ?? false;
  }
  function updateBundleOpen(key: string, entry: BundleOpenStatus) {
    bundleOpenStatuses.set(key, entry);
    for (const controls of document.querySelectorAll<HTMLElement>('[data-bundle-item]')) {
      if (controls.dataset.bundleItem === key) paintBundleOpen(controls);
    }
  }
  async function openBundle(target: PageTarget, key: string) {
    if (bundleOpenStatuses.get(key)?.pending) return;
    const activeSession = session;
    updateBundleOpen(key, { pending: true, error: false, message: '연결된 대상의 열기를 요청하는 중…' });
    let entry: BundleOpenStatus;
    try {
      const reply = await window.bundlePanel.open(target);
      entry = { pending: false, error: !reply.ok, message: reply.message };
    } catch {
      entry = { pending: false, error: true, message: '열기를 요청하지 못했어요. 다시 시도해 주세요.' };
    }
    if (session === activeSession) updateBundleOpen(key, entry);
  }

  function addLinkActions(line: HTMLElement, kind: PageTarget['kind'], id: string, title: string,
    { hasPage, appName, bundleLinkCount }: { hasPage?: boolean; appName?: string; bundleLinkCount?: number }, practice?: 'page-link' | 'page-open') {
    const target = { kind, id };
    const apps = practice || id.startsWith('guide-') ? undefined : window.appPanel;
    const controls = document.createElement('div'); controls.className = 'actions page-actions';
    const status = document.createElement('p'); status.className = 'detail page-status'; status.setAttribute('role', 'status');
    const showStatus = (text: string, error: boolean) => {
      status.textContent = text; status.dataset.error = String(error);
    };
    const button = (label: string, action: () => Promise<void>) => {
      const node = document.createElement('button');
      node.type = 'button'; node.className = 'secondary'; node.textContent = label;
      node.setAttribute('aria-label', `${label} · ${title}`);
      node.onclick = async () => {
        cancelAutoClose(); savedResult = undefined; node.disabled = true; showStatus('', false);
        try { await action(); } finally { node.disabled = false; }
      };
      controls.append(node);
      return node;
    };
    if (state?.canBundleLinks && apps?.available && window.bundlePanel) {
      const count = bundleLinkCount ?? (Number(Boolean(hasPage)) + Number(Boolean(appName)));
      const key = `${kind}:${id}`;
      controls.dataset.bundleItem = key;
      if (count) {
        const open = button(`함께 열기 · ${count}개`, () => openBundle(target, key));
        open.dataset.bundleOpen = '';
      }
      const manage = button(count ? '연결 관리' : '앱·웹 연결', async () => {
        const activeSession = session;
        const inToday = Boolean(line.closest('#today-summary'));
        try {
          const reply = await window.bundlePanel.read(target);
          if (session !== activeSession || bundleEditor.open || pageEditor.open || repeatEditor.open || !manage.isConnected) return;
          if (!reply.ok) { showStatus(reply.message, true); return; }
          bundleEdit = { target, details: reply, inToday };
          renderBundleEditor();
          bundleEditor.showModal();
          (bundleUrl.disabled ? bundleClose : bundleUrl).focus();
        } catch { showStatus('연결 목록을 읽지 못했어요. 다시 시도해 주세요.', true); }
      });
      manage.dataset.bundleManage = key;
      const openResult = document.createElement('p');
      openResult.className = 'detail page-status';
      openResult.dataset.bundleOpenResult = '';
      openResult.setAttribute('role', 'status');
      controls.append(status, openResult);
      paintBundleOpen(controls);
      line.append(controls);
      return controls;
    }
    if (hasPage && practice !== 'page-link') {
      const open = button('페이지 열기', async () => {
        try {
          const reply = await window.pagePanel.open(target);
          showStatus(reply.message, !reply.ok);
        } catch { showStatus('페이지를 열지 못했어요. 다시 시도해 주세요.', true); }
      });
      if (practice && !guide?.pageRequested) open.dataset.guideNext = '';
    }
    if (practice === 'page-open' && hasPage) {
      if (guide?.pageRequested) {
        const seen = guideButton('페이지가 열렸어요', 'seen', true);
        seen.dataset.guideNext = '';
        controls.append(seen);
      }
      controls.append(status); line.append(controls);
      return controls;
    }
    const edit = !appName || hasPage ? button(hasPage ? '페이지 수정' : '페이지 연결', async () => {
      const activeSession = session;
      try {
        const reply = await window.pagePanel.read(target);
        if (session !== activeSession || pageEditor.open || !edit?.isConnected) return;
        if (!reply.ok) { showStatus(reply.message, true); return; }
        pageTrigger = edit; pageTarget = target;
        document.querySelector('#page-item')!.textContent = reply.title;
        pageScope.hidden = !reply.repeated;
        pageAutoOpen.checked = reply.autoOpen ?? true;
        pageUrl.value = reply.url ?? ''; pageRemove.hidden = reply.url === null;
        pageEditor.showModal(); pageUrl.focus();
      } catch { showStatus('페이지 연결을 읽지 못했어요. 다시 시도해 주세요.', true); }
    }) : undefined;
    if (edit) {
      edit.dataset.pageEdit = `${kind}:${id}`;
      if (practice) edit.dataset.guideNext = '';
    }
    if (apps?.available && !hasPage) {
      const key = `${kind}:${id}`;
      const changeApp = async (action: 'choose' | 'remove') => {
        const inToday = Boolean(line.closest('#today-summary'));
        const activeSession = session;
        try {
          const reply = await apps[action](target);
          if (session !== activeSession || reply.cancelled) return;
          if (!reply.ok) { showStatus(reply.message, true); return; }
          await refresh();
          if (session !== activeSession) return;
          const replacement = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-app-choose]')).find(node =>
            node.dataset.appChoose === key && Boolean(node.closest('#today-summary')) === inToday);
          const success = replacement?.parentElement?.querySelector('.page-status');
          if (success) success.textContent = reply.message;
          (replacement ?? input).focus();
        } catch { showStatus('앱 연결을 저장하지 못했어요. 다시 시도해 주세요.', true); }
      };
      if (appName) {
        const open = button(`앱 열기 · ${appName}`, async () => {
          try {
            const reply = await apps.open(target);
            showStatus(reply.message, !reply.ok);
          } catch { showStatus('앱을 열지 못했어요. 다시 시도해 주세요.', true); }
        });
        open.classList.add('app-open');
      }
      const choose = button(appName ? '앱 변경' : '앱 연결', () => changeApp('choose'));
      choose.dataset.appChoose = key;
      if (appName) button('앱 연결 해제', () => changeApp('remove'));
    }
    controls.append(status); line.append(controls);
    return controls;
  }
  async function savePage(url: string | null) {
    if (!pageTarget || pageBusy) return;
    const target = pageTarget, trigger = pageTrigger, activeSession = session;
    const inToday = Boolean(trigger?.closest('#today-summary'));
    setPageBusy(true); pageError.textContent = ''; pageUrl.removeAttribute('aria-invalid');
    let failure: import('../shared/page-link').PageReply;
    try {
      const reply = await window.pagePanel.save(target, url, pageScope.hidden || url === null ? undefined : pageAutoOpen.checked);
      if (session !== activeSession) return;
      if (reply.ok) {
        closePageEditor();
        await refresh();
        if (session !== activeSession) return;
        const buttons = document.querySelectorAll<HTMLButtonElement>('[data-page-edit]');
        const replacement = Array.from(buttons).find(button =>
          button.dataset.pageEdit === `${target.kind}:${target.id}` &&
          Boolean(button.closest('#today-summary')) === inToday);
        if (!pageEditor.open && !(target.kind === 'task' && guide?.stage === 'baby' && guide.targetId === target.id && focusGuideTask()))
          (replacement ?? input).focus();
        const status = replacement?.parentElement?.querySelector('.page-status');
        if (status) status.textContent = reply.message;
        return;
      }
      failure = reply;
    } catch { failure = { ok: false, message: '페이지 연결을 저장하지 못했어요. 다시 시도해 주세요.' }; }
    if (session !== activeSession) return;
    setPageBusy(false); pageError.textContent = failure.message;
    if (failure.invalidUrl) pageUrl.setAttribute('aria-invalid', 'true');
    (url === null ? pageRemove : pageUrl).focus();
  }
  pageForm.onsubmit = event => { event.preventDefault(); void savePage(pageUrl.value); };
  pageUrl.oninput = () => { pageError.textContent = ''; pageUrl.removeAttribute('aria-invalid'); };
  pageRemove.onclick = () => { void savePage(null); };
  pageClose.onclick = cancelPageEdit;
  pageEditor.oncancel = event => { event.preventDefault(); cancelPageEdit(); };
  input.addEventListener('compositionstart', () => { composing = true; cancelAutoClose(); });
  input.addEventListener('compositionend', () => {
    composing = false;
    if (submitAfterComposition) {
      submitAfterComposition = false; const activeSession = session;
      setTimeout(() => { if (session === activeSession && !busy && !composing) form.requestSubmit(submit); }, 0);
    }
  });
  input.addEventListener('input', () => {
    chosenAIText = undefined;
    if (queryFromRequest) discardQueryDraft();
    cancelAutoClose(); requestId = crypto.randomUUID();
    if (!guide || draftTimer === 'named') discardDraft(true);
    requestMessage(savedResult ?? '');
  });
  form.addEventListener('keydown', event => {
    if (event.key === 'Enter' && (composing || event.isComposing || event.keyCode === 229)) {
      event.preventDefault(); submitAfterComposition = true;
    }
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy || composing) return;
    cancelAutoClose(); savedResult = undefined;
    if (draftTimer === 'named') discardDraft();
    discardQueryDraft();
    let text = input.value.trim();
    if (!text) { requestMessage('부탁할 내용을 적어 주세요.', true); input.focus(); return; }
    const quietSession = session;
    setBusy(true);
    try {
      const quiet = await window.timerPanel.quiet(text);
      if (session !== quietSession) return;
      if (quiet) {
        if (quiet.ok) input.value = '';
        requestMessage(quiet.message, !quiet.ok);
        return;
      }
    } catch {
      if (session === quietSession) requestMessage('부탁을 확인하지 못했어요. 다시 보내 주세요.', true);
      return;
    } finally {
      if (session === quietSession) { setBusy(false); input.focus(); }
    }
    if (guide) discardDraft(true);
    const excludeOnly = /^캘린더는\s*필요\s*없(?:어(?:요)?|습니다)[.!?。！？]*$/.test(text);
    if (excludeOnly && offeredCalendar) {
      input.value = ''; await answerCalendar(false); return;
    }
    if (excludeOnly) {
      if (!calendarRequest) {
        requestMessage('이번에 뺄 일정이나 할 일을 먼저 입력해 주세요.', false, 'info'); return;
      }
      text = `${calendarRequest} 캘린더는 필요 없어`;
      input.value = text;
    }
    clearCalendarOffer(true);
    calendarRequest = undefined;
    updateRequestPlaceholder();
    if ((guide?.step === 'timer' || guide?.step === 'schedule' || guide?.step === 'task' || guide?.step === 'child-time' || guide?.step === 'memo-save') && !guide.armedId) {
      requestMessage('위 안내에서 체험 시작을 먼저 눌러 주세요.', false, 'info');
      return;
    }
    const practice = guide?.armedId && (guide.step === 'timer' || guide.step === 'schedule' || guide.step === 'child-time') ? guide : null;
    let explicitTimedSchedule = false;
    // The card stays while the user types (they may read it while writing); any new request closes it.
    hideToday(); hideMemos();
    // Typing cleared the result line; say at once that the request is being read, since the readers below are asynchronous.
    requestMessage('요청을 확인하고 있어요…');
    if (!guide && !queryPhrases.hidden && /라고\s*하면/.test(text)) {
      const activeSession = session;
      let focus = input as HTMLElement;
      setBusy(true); discardDraft();
      try {
        const reply = await window.queryPhrasePanel.teach(text);
        if (session !== activeSession) return;
        if (reply?.kind === 'confirm') {
          queryVersion++;
          showQueryConfirmation(reply, true);
          queryInput.value = reply.item.phrase;
          queryTarget.value = reply.item.target;
          queryPhrases.open = true;
          requestMessage('표현과 열어 볼 목록을 확인한 뒤 저장해 주세요.', false, 'info');
          focus = querySave;
          return;
        }
        if (reply?.kind === 'error') { requestMessage(reply.message, true); return; }
      } catch {
        if (session === activeSession) requestMessage('가르칠 말을 확인하지 못했어요. 다시 보내 주세요.', true);
        return;
      } finally {
        if (session === activeSession) { setBusy(false); focus.focus(); }
      }
    }
    if (guide?.stage === 'child' && (guide.step === 'memo-save' || guide.step === 'memo-find')) {
      const activeSession = session;
      const saving = guide.step === 'memo-save';
      setBusy(true); discardDraft();
      try {
        const reply = await window.memoPanel.ask(text);
        if (session !== activeSession) return;
        if (reply) showMemo(reply);
        else requestMessage(saving ? '「주차 B2 기억해 줘」처럼 메모를 부탁해 주세요.'
          : '「주차 어디였지?」처럼 기억한 내용을 물어봐 주세요.', true);
      } catch {
        if (session === activeSession) requestMessage('메모 요청을 확인하지 못했어요. 다시 시도해 주세요.', true);
      } finally {
        if (session === activeSession) { setBusy(false); (memoToken ? memoSave : input).focus(); }
      }
      return;
    }
    // The main process decides whether a clear obligation warrants a task preview.
    const explicitTask = /추가\s*(?:해\s*)?(?:줘요?|주세요|줄래요?)|할\s*일.*(?:등록|넣어)/.test(text);
    const practiceTask = guide?.step === 'task' ? guide.armedId : null;
    if (!practice && (practiceTask || explicitTask || /오늘.*야\s*(?:해|합니다|돼|됩니다)/.test(text))) {
      const activeSession = session;
      setBusy(true); discardDraft();
      try {
        const reply = await window.taskPanel.ask(text, practiceTask ?? undefined);
        if (session !== activeSession || (practiceTask && guide?.armedId !== practiceTask)) return;
        if (reply && reply.kind !== 'schedule') { showTask(reply); practiceTaskDraft = Boolean(practiceTask) && reply.kind === 'confirm'; return; }
        explicitTimedSchedule = reply?.kind === 'schedule';
        if (practiceTask) { requestMessage('오늘 할 일 하나를 부탁해 주세요. 예: 「오늘 책 읽기 추가해 줘」', true); return; }
        if (explicitTask && !explicitTimedSchedule) { requestMessage('지금은 할 일을 등록할 수 없어요.', true); return; }
      } catch {
        if (session !== activeSession) return;
        if (explicitTask || practiceTask) { requestMessage('할 일 요청을 처리하지 못했어요. 다시 시도해 주세요.', true); return; }
      } finally {
        if (session === activeSession) { setBusy(false); if (taskToken) taskSave.focus(); }
      }
    }
    // A today question shows the read-only card instead of becoming a schedule preview (D-076);
    // a schedule question the baby cannot read yet gets a usage hint instead of a timer or time prompt.
    if (!practice && !explicitTimedSchedule && !/타이머/.test(text)) {
      const activeSession = session;
      setBusy(true); discardDraft();
      try {
        // If the today channel is unavailable (e.g. assistant storage failed), fall back to the normal route.
        let summary: Awaited<ReturnType<typeof window.todayPanel.ask>> = null;
        try { summary = await window.todayPanel.ask(text); } catch { /* Keep the normal route. */ }
        if (session !== activeSession) return;
        if (summary && 'hint' in summary) { requestMessage(summary.hint, false, 'info'); return; }
        if (summary) {
          input.value = ''; requestId = crypto.randomUUID();
          const headline = todayHeadline(summary);
          if (summary.empty && !summary.done.length && !summary.weeklyLine) { requestMessage(headline); return; }
          // No 8-second auto close: the card is for reading; Esc or 닫기 closes the window.
          eveningExplanation.hidden = true;
          showToday(summary); requestMessage(headline, false, summary.weeklyReadError ? 'error' : undefined); todayHeadlineShown = headline;
          return;
        }
      } finally {
        if (session === activeSession) { setBusy(false); if (!focusGuideTask()) input.focus(); }
      }
    }
    // The child's 「기억해 줘」 board (D-091 ②). The main process answers null for the baby and for any sentence
    // another reader takes (a date or time stays a schedule), so the routes below are unchanged then.
    if (!practice && !explicitTimedSchedule && !/타이머/.test(text)) {
      const activeSession = session;
      setBusy(true); discardDraft();
      let memo: import('../shared/memo').MemoReply | null = null;
      try { memo = await window.memoPanel.ask(text); } catch { memo = null; }
      if (session !== activeSession) return;
      setBusy(false);
      if (memo) { showMemo(memo); return; }
    }
    // Route calendar-looking requests to the existing preview; interpretation remains in the service.
    // Busy first: the route question below is asynchronous, and a repeated submit must not slip through meanwhile.
    setBusy(true); discardDraft();
    const activeSession = session;
    // A spoken cancel/move of an existing alarm or reminder (A2): candidates become buttons; nothing changes until one is pressed.
    if (!practice && !explicitTimedSchedule && !/타이머/.test(text)) {
      let edit: Awaited<ReturnType<typeof window.assistantPanel.editPreview>> = null;
      try { edit = await window.assistantPanel.editPreview(requestId, text); } catch { edit = null; }
      if (session !== activeSession) return;
      if (edit) {
        if (edit.kind === 'message') {
          const canChoose = Boolean(edit.clarification || edit.checkList);
          requestMessage(edit.message, !canChoose, canChoose ? 'info' : undefined);
          if (edit.clarification) { for (const choice of edit.clarification.choices) choices.append(choiceButton(choice)); clarification.hidden = false; }
          if (edit.checkList) appendEditListButton();
        } else {
          requestMessage(edit.proposal.message, false, 'info');
          const token = edit.proposal.token;
          const press = async (keys: string[]) => {
            if (busy) return;
            setBusy(true); clarification.hidden = true; choices.replaceChildren();
            try {
              const reply = await window.assistantPanel.applyEdit(token, keys);
              requestMessage(reply.message, !reply.ok); void refresh(); void refreshSchedules();
              if (reply.ok) { input.value = ''; requestId = crypto.randomUUID(); startAutoClose(reply.message); }
            } catch { requestMessage('바꾸지 못했어요. 목록을 확인해 주세요.', true); }
            finally { setBusy(false); input.focus(); }
          };
          for (const candidate of edit.proposal.candidates) {
            const button = document.createElement('button'); button.type = 'button'; button.className = 'secondary'; button.dataset.editKey = candidate.key;
            const label = `${candidate.label} · ${candidate.detail}`;
            const target = candidate.repeatTime;
            if (target) {
              button.textContent = `선택: ${label}`;
              button.onclick = () => {
                if (busy || !button.isConnected) return;
                const { clock, ...occurrence } = target;
                openRepeatEditor(occurrence, candidate.label, clock, button, candidate.detail);
              };
            } else {
              button.textContent = `${edit.proposal.action === 'cancel' ? '취소' : '옮기기'}: ${label}`;
              button.onclick = () => { void press([candidate.key]); };
            }
            choices.append(button);
          }
          if (edit.proposal.allowAll) {
            const all = document.createElement('button'); all.type = 'button'; all.className = 'secondary'; all.dataset.editKey = '*';
            all.textContent = `${edit.proposal.candidates.length}개 모두 ${edit.proposal.action === 'cancel' ? '취소' : '옮기기'}`;
            all.onclick = () => { void press(edit!.kind === 'proposal' ? edit.proposal.candidates.map(c => c.key) : []); };
            choices.append(all);
          }
          if (edit.proposal.checkList) appendEditListButton();
          clarification.hidden = false;
        }
        setBusy(false); input.focus();
        return;
      }
    }
    // The cue list lives in src/assistant/request-route.ts (shared with the baseline runner); this is only a fallback.
    let route: 'timer' | 'calendar' | 'snack' = explicitTimedSchedule || practice?.step === 'schedule' || practice?.step === 'child-time' ? 'calendar' : 'timer';
    if (!practice && !explicitTimedSchedule && !/타이머/.test(text)) {
      try { route = await window.requestRoute.route(text); }
      catch {
        route = /^간식(?:\s*(?:먹|줘|주세요|달라)|[?？!.~]*$)/.test(text) ? 'snack' :
          /알람|알림|리마인더|알려\s*줘|오늘|내일|모레|오전|오후|매일|평일|주말|매주|매달|매월|\d{4}-\d{2}-\d{2}|\d{1,2}:\d{2}|\d\s*일|\d\s*(?:시간|분)\s*(?:뒤|후)/.test(text) ? 'calendar' : 'timer';
      }
      if (session !== activeSession) return;
      if (route === 'calendar') requestMessage('날짜와 시간을 확인하고 있어요…');
    }
    const calendar = route === 'calendar';
    let firstChoice: HTMLButtonElement | undefined;
    try {
      if (calendar) {
        const reply = await window.schedulePanel.preview(practice?.armedId ?? requestId, text);
        if (session !== activeSession) return;
        const understood = chosenAIText;
        chosenAIText = undefined;
        firstChoice = showSchedulePreview(reply, understood);
      } else {
        const snack = route === 'snack';
        const reply = snack ? await window.assistantPanel.snack() : practice || /타이머/.test(text) ?
          await window.assistantPanel.submitTimer(practice?.armedId ?? requestId, text, menu.value as import('../shared/assistant-panel').TimerMenu) : await window.timerPanel.submit(requestId, text);
        if ('needsPinConfirmation' in reply && reply.needsPinConfirmation) {
          const pendingId = requestId; const pendingText = text;
          askPin(async () => {
            try { const saved = await window.assistantPanel.submitTimer(pendingId, pendingText, 'pinned', true); requestMessage(saved.message, !saved.ok); if (saved.ok) { input.value = ''; requestId = crypto.randomUUID(); } await refresh(); }
            catch { requestMessage('교체하지 못했어요. 다시 확인해 주세요.', true); }
          });
        }
        if (session !== activeSession) return;
        if ('preview' in reply && reply.preview) { firstChoice = showSchedulePreview(reply.preview); return; }
        requestMessage(reply.message, !reply.ok); void refresh();
        if (reply.ok) {
          input.value = ''; requestId = crypto.randomUUID();
          startAutoClose(reply.message);
        }
      }
    } catch {
      if (session === activeSession) requestMessage(calendar ? '내용을 확인하지 못했습니다. 입력은 그대로 두었으니 다시 보내 주세요.' : '저장 여부를 확인하지 못했습니다. 같은 입력으로 다시 확인할 수 있습니다.', true);
    } finally {
      if (session === activeSession) {
        setBusy(false);
        (draftId ? confirmButton : firstChoice ?? input).focus();
      }
    }
  });
  function showSchedulePreview(reply: import('../shared/schedule').SchedulePreview, chosen?: string) {
    clarification.setAttribute('aria-label', clarificationLabel);
    const understood = reply.understoodText ?? chosen;
    aiUnderstood.textContent = understood ? `알아들은 말: ${understood}` : '';
    aiUnderstood.hidden = !understood;
    scheduleTimeNote.hidden = !reply.ok;
    const calendar = reply.ok ? reply.calendarTarget : undefined;
    scheduleAddCalendar.checked = false;
    scheduleCalendarOption.hidden = !calendar;
    scheduleCalendarName.textContent = calendar ?? '';
    scheduleCalendar.hidden = !reply.ok || !reply.calendarExcluded;
    const timer = !reply.ok && (reply.namedTimer ?? reply.aiTimer);
    if (timer) {
      draftId = timer.id;
      draftTimer = !reply.ok && reply.namedTimer ? 'named' : 'ai';
      if (draftTimer === 'named') {
        confirmationTitle.textContent = '이 타이머를 시작할까요?';
        confirmButton.textContent = '시작';
        editButton.textContent = '취소';
      }
      const seconds = timer.durationMs / 1000;
      const duration = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
        .map((value, i) => value ? `${value}${['시간', '분', '초'][i]}` : '').filter(Boolean).join(' ');
      document.querySelector('#schedule-summary')!.textContent = `타이머 · ${duration}\n${timer.title}`;
      filledRow.hidden = true;
      confirmation.hidden = false;
      requestMessage(reply.message, false, 'info');
      return;
    }
    // An answer to 「몇 시에 끝나요?」 was joined to the question: show the whole sentence, so 수정하기 keeps it.
    if (reply.joined) input.value = reply.joined;
    // A preview waiting for confirmation, an AM/PM question or the child's 「몇 시에 끝나요?」 is guidance (i), not a finished result (D-077).
    const asking = !reply.ok && (reply.clarification !== undefined || reply.shortMonthDay !== undefined || reply.asksEndTime === true);
    const message = !reply.ok && reply.clarification && understood
      ? `${reply.message} 알아들은 말: ${understood}` : reply.message;
    requestMessage(message, !reply.ok && !reply.asksEndTime && reply.shortMonthDay === undefined, reply.ok || asking ? 'info' : undefined);
    if (reply.ok) {
      draftId = reply.draft.id;
      calendarRequest = calendar ? (reply.understoodText ?? input.value.trim()) : undefined;
      const repeat = reply.draft.recurrence;
      document.querySelector('#schedule-summary')!.textContent = repeat
        ? `${reply.draft.kind === 'alarm' ? '알람' : '리마인더'} · ↻ ${repeat.label} ${String(repeat.hour).padStart(2, '0')}:${String(repeat.minute).padStart(2, '0')}\n다음 회차 ${scheduleTime(reply.draft)}\n${reply.draft.content}`
        : `${reply.draft.kind === 'alarm' ? '알람' : '리마인더'}\n${reply.filledTime ? reply.draft.localDateTime.slice(0, 10) + ' · ' + reply.draft.timeZone : scheduleTime(reply.draft)}\n${reply.draft.content}`;
      filledRow.hidden = !reply.filledTime;
      if (reply.filledTime) {
        filledInput.value = reply.draft.localDateTime.slice(11);
        filledInput.removeAttribute('aria-invalid');
        clockError.hidden = true;
      }
      confirmation.hidden = false;
    } else if (reply.clarification) {
      for (const choice of reply.clarification.choices) choices.append(choiceButton(choice, understood));
      clarification.hidden = false;
    } else if (reply.shortMonthDay !== undefined) {
      const id = requestId;
      const activeSession = session;
      clarification.setAttribute('aria-label', `${reply.shortMonthDay}일이 없는 달의 알림 방식`);
      let firstChoice: HTMLButtonElement | undefined;
      for (const [policy, label] of [['skip', '그 달은 건너뛰기'], ['last-day', '그 달의 마지막 날에 알리기']] as const) {
        const button = document.createElement('button');
        button.type = 'button'; button.className = 'secondary'; button.textContent = label;
        button.addEventListener('keydown', preventRepeatedConfirmation);
        firstChoice ??= button;
        button.onclick = async () => {
          if (busy || !button.isConnected || id !== requestId || session !== activeSession) return;
          setBusy(true);
          try {
            const selected = await window.schedulePanel.chooseShortMonth(id, policy);
            if (session !== activeSession) return;
            choices.replaceChildren(); clarification.hidden = true;
            showSchedulePreview(selected, understood);
          } catch {
            if (session === activeSession) requestMessage('선택을 확인하지 못했어요. 다시 선택해 주세요.', true);
          } finally {
            if (session === activeSession) {
              setBusy(false);
              if (draftId) confirmButton.focus();
              else if (button.isConnected) button.focus();
              else input.focus();
            }
          }
        };
        choices.append(button);
      }
      clarification.hidden = false;
      return firstChoice;
    } else if (reply.asksEndTime) {
      // The question waits in the main process; the next lone time typed here answers it.
      input.value = ''; requestId = crypto.randomUUID(); input.placeholder = '끝나는 시각 (예: 오후 4시)';
    }
  }
  function preventRepeatedConfirmation(event: KeyboardEvent) {
    if ((event.key === 'Enter' || event.key === ' ') && (event.repeat || event.isComposing)) event.preventDefault();
  }
  confirmButton.addEventListener('keydown', preventRepeatedConfirmation);
  confirmButton.onclick = () => { void confirmPreview(); };
  async function confirmPreview(replaceMode?: import('../shared/timer').TimerMenu) {
    if (busy || !draftId) return;
    const clock = filledRow.hidden ? undefined : filledInput.value;
    if (clock !== undefined && !filledInput.validity.valid) {
      clockError.hidden = false;
      filledInput.setAttribute('aria-invalid', 'true');
      filledInput.focus();
      return;
    }
    cancelAutoClose(); setBusy(true);
    const activeSession = session;
    try {
      const id = draftId;
      const timer = draftTimer;
      const mode = replaceMode ?? menu.value as import('../shared/timer').TimerMenu;
      const replace = replaceMode !== undefined;
      const reply = timer === 'named' ? await window.timerPanel.confirmNamed(id, mode, replace) :
        timer === 'ai' ? await window.schedulePanel.confirmAITimer(id, mode, replace) :
          await window.schedulePanel.confirm(id, clock, !scheduleCalendarOption.hidden && scheduleAddCalendar.checked);
      if (session !== activeSession) return;
      if ('needsPinConfirmation' in reply && reply.needsPinConfirmation) {
        askPin(async () => { if (draftId === id && draftTimer === timer) await confirmPreview('pinned'); });
        return;
      }
      if ('renewedDraft' in reply && reply.renewedDraft) {
        showSchedulePreview({ ok: true, draft: reply.renewedDraft, message: reply.message });
        return;
      }
      displayCalendarReply(reply, !reply.ok);
      if ('calendarReconfirm' in reply && reply.calendarReconfirm) discardDraft();
      if ('timerReconfirm' in reply && reply.timerReconfirm) discardDraft();
      if (reply.ok) { input.value = ''; requestId = crypto.randomUUID(); discardDraft(); }
      if (timer === 'named') void refresh();
      void refreshSchedules();
    } catch {
      if (session === activeSession) requestMessage('저장 여부를 확인하지 못했습니다. 같은 확인 버튼으로 다시 확인할 수 있습니다.', true);
    } finally {
      if (session === activeSession) { setBusy(false); if (!draftId) input.focus(); else confirmButton.focus(); }
    }
  }
  function showTask(reply: import('../shared/task').TaskReply) {
    if(reply.kind==='message') { requestMessage(reply.message,reply.error); return; }
    taskToken=reply.token;
    calendarRequest = reply.calendarTarget ? input.value.trim() : undefined;
    document.querySelector('#task-text')!.textContent=`${reply.date} · ${reply.text}`;
    document.querySelector('#task-message')!.textContent = reply.calendarTarget
      ? `${reply.message} 저장한 뒤 「${reply.calendarTarget}」 캘린더에도 추가할지 물어볼게요.` : reply.message;
    taskConfirmation.hidden=false; requestMessage(reply.message,false,'info'); taskSave.focus();
  }
  taskSave.onclick=async()=>{
    if(busy||!taskToken) return;
    const token=taskToken, activeSession=session; setBusy(true);
    try {
      const reply=await window.taskPanel.confirm(token);
      if(session!==activeSession) return;
      displayCalendarReply(reply,!reply.ok);
      if (reply.calendarReconfirm) discardDraft();
      if(reply.ok) {
        taskToken=undefined; practiceTaskDraft=false; taskConfirmation.hidden=true; input.value=''; calendarRequest=undefined;
        offeredCalendar = reply.calendarOffer;
        calendarOffer.hidden = !offeredCalendar;
        await refresh();
      }
    } catch { if(session===activeSession) requestMessage('할 일을 저장하지 못했어요.',true); }
    finally { if(session===activeSession) { setBusy(false); if(taskToken) taskSave.focus(); else if(offeredCalendar) calendarAdd.focus(); else (document.querySelector<HTMLButtonElement>('#guide-open-tasks') ?? input).focus(); } }
  };
  document.querySelector<HTMLButtonElement>('#task-edit')!.onclick=()=>{ if(!busy) { discardDraft(); input.focus(); } };
  function taskActions(line: HTMLElement, row: import('../shared/today-summary').TodayLine, practice = false) {
    const actions=document.createElement('div'); actions.className='actions task-actions';
    const button=(label:string, callback:()=>void)=>{const b=document.createElement('button');b.type='button';b.textContent=label;b.onclick=callback;return b;};
    const id=row.key.slice(5);
    const perform=async(action:'done'|'cancel'|'move',date='')=>{
      if(busy) return;
      const activeSession=session; clearCalendarOffer(true); discardDraft(); setBusy(true);
      try {
        if (action === 'done') {
          const reply = await window.taskPanel.complete(id);
          if (session !== activeSession) return;
          requestMessage(reply.message, !reply.ok);
          if (practice && reply.ok) {
            const completed = await window.todayPanel.ask('오늘 할 일').catch(() => null);
            if (session === activeSession && completed && !('hint' in completed)) showToday(completed);
          }
          await refresh();
        }
        else { const reply=await window.taskPanel.prepare(id,action,date); if(session===activeSession) showTask(reply); }
      } catch { if(session===activeSession) requestMessage('할 일을 처리하지 못했어요.',true); }
      finally {if(session===activeSession){setBusy(false);if(taskToken)taskSave.focus();}}
    };
    const linkEditor = async () => {
      if (busy) return;
      const activeSession = session;
      const stillOpen = () => activeSession === session && actions.isConnected;
      cancelAutoClose();
      setBusy(true);
      try {
        const links = await window.taskPanel.preparationLinks(id);
        if (!stillOpen()) return;
        if (!links) { requestMessage('이 할 일의 일정 연결을 열 수 없어요.', true); return; }
        const label = document.createElement('label');
        label.textContent = '준비할 일정';
        const choices = document.createElement('select');
        choices.add(new Option(links.schedules.length ? '일정을 골라 주세요' : '연결할 예정 일정이 없어요', ''));
        for (const schedule of links.schedules)
          choices.add(new Option(`${schedule.when} · ${schedule.title}`, schedule.id));
        if (links.linkedId && !links.schedules.some(schedule => schedule.id === links.linkedId))
          choices.add(new Option('현재 연결 · 예정 목록에서 사라진 일정', links.linkedId, false, true));
        choices.value = links.linkedId ?? '';
        label.append(choices);
        const save = async (scheduleId: string) => {
          if (busy || !stillOpen()) return;
          setBusy(true);
          try {
            const reply = await window.taskPanel.setPreparationLink(id, links.linkedId ?? '', scheduleId);
            if (!stillOpen()) return;
            requestMessage(reply.message, !reply.ok);
            if (reply.ok) normal(true);
          } catch { if (stillOpen()) requestMessage('일정 연결을 저장하지 못했어요.', true); }
          finally { if (session === activeSession) setBusy(false); }
        };
        const saveButton = button('연결 저장', () => void save(choices.value));
        const update = () => { saveButton.disabled = !choices.value || choices.value === links.linkedId; };
        choices.onchange = update;
        update();
        const back = button('닫기', () => normal(true));
        actions.dataset.preparationEditor = '';
        actions.replaceChildren(label, saveButton,
          ...(links.linkedId ? [button('연결 해제', () => void save(''))] : []), back);
        (links.schedules.length ? choices : back).focus();
      } catch { if (stillOpen()) requestMessage('연결할 일정을 읽지 못했어요.', true); }
      finally { if (session === activeSession) setBusy(false); }
    };
    const normal=(restoreFocus = false)=>{
      delete actions.dataset.preparationEditor;
      actions.replaceChildren(button('완료',()=>void perform('done')),button('날짜 이동',()=>{
        if(busy)return;
        const label=document.createElement('label');label.textContent='옮길 날짜';
        const date=document.createElement('input');date.type='date';date.value=row.time;label.append(date);
        actions.replaceChildren(label,button('날짜 확인',()=>void perform('move',date.value)),button('그대로 두기',()=>normal(true)));date.focus();
      }),button('취소',()=>void perform('cancel')));
      if (state?.canLinkPreparation) {
        const link = button('준비 일정 연결', () => void linkEditor());
        actions.append(link);
        if (restoreFocus) link.focus();
      }
    };
    if (practice) {
      const done = button('완료', () => void perform('done'));
      done.dataset.guideNext = '';
      actions.append(done);
    } else normal();
    line.append(actions);
  }
  type CheckEditorDraft = { text: string; start: number | null; end: number | null; direction: 'forward' | 'backward' | 'none' | null };
  function taskChecklist(line: HTMLElement, row: import('../shared/today-summary').TodayLine, draft?: CheckEditorDraft) {
    const checks = row.checklist!;
    const id = row.key.slice(5);
    const editable = row.note !== '할 일 · 완료';
    const currentControls = () => todayGroups.querySelector<HTMLElement>(`[data-today="${row.key}"] .task-checklist`);
    const focusNext = (checkId?: string) => {
      const controls = currentControls();
      if (!controls) return;
      const next = checkId && Array.from(controls.querySelectorAll<HTMLInputElement>('input[data-check]'))
        .find(check => !check.disabled && check.dataset.check !== checkId);
      (next || controls.querySelector<HTMLElement>('[data-check-add]:not([hidden]), form:not([hidden]) input') ||
        todaySection.querySelector<HTMLElement>('#today-title'))?.focus();
    };
    const save = async (action: () => Promise<import('../shared/task').TaskChangeReply>, checkId?: string) => {
      if (busy) return;
      const activeSession = session;
      cancelAutoClose(); setBusy(true);
      try {
        const reply = await action();
        if (session !== activeSession) return;
        requestMessage(reply.message, !reply.ok);
        if (reply.ok && !checkId) {
          const controls = currentControls();
          const editor = controls?.querySelector('form');
          const add = controls?.querySelector<HTMLButtonElement>('[data-check-add]');
          if (editor && add) { editor.reset(); editor.hidden = true; add.hidden = false; }
        }
        await refresh();
        if (reply.ok && session === activeSession) focusNext(checkId);
      } catch {
        if (session === activeSession) requestMessage('하위 항목을 저장하지 못했어요.', true);
      } finally {
        if (session === activeSession) setBusy(false);
      }
    };

    const section = document.createElement('div');
    section.className = 'task-checklist';
    if (checks.length) {
      const list = document.createElement('ul');
      list.setAttribute('aria-label', `${row.title} 하위 항목`);
      for (const check of checks) {
        const item = document.createElement('li');
        const label = document.createElement('label');
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox'; checkbox.checked = check.done; checkbox.disabled = check.done || !editable;
        checkbox.dataset.check = check.id;
        checkbox.onchange = () => {
          checkbox.checked = check.done;
          void save(() => window.taskPanel.completeCheck(id, check.id), check.id);
        };
        const text = document.createElement('span');
        text.textContent = check.text;
        label.append(checkbox, text);
        item.append(label); list.append(item);
      }
      section.append(list);
    }
    if (editable) {
      const add = document.createElement('button');
      add.type = 'button'; add.className = 'secondary'; add.dataset.checkAdd = '';
      add.textContent = '하위 항목 추가';
      const editor = document.createElement('form');
      editor.hidden = !draft;
      add.hidden = Boolean(draft);
      const label = document.createElement('label');
      label.textContent = '하위 항목';
      const text = document.createElement('input');
      text.type = 'text'; text.required = true; text.maxLength = 240; text.value = draft?.text ?? '';
      const error = document.createElement('p');
      error.className = 'task-check-error detail';
      error.setAttribute('role', 'alert');
      error.id = `task-check-error-${id}`;
      text.setAttribute('aria-describedby', error.id);
      const showError = (message: string) => {
        error.textContent = message;
        text.setAttribute('aria-invalid', String(Boolean(message)));
      };
      if (draft) text.setSelectionRange(draft.start, draft.end, draft.direction ?? undefined);
      text.oninput = () => showError('');
      let composingCheck = false;
      text.addEventListener('compositionstart', () => { composingCheck = true; });
      text.addEventListener('compositionend', () => { composingCheck = false; });
      text.onkeydown = event => {
        if (event.key === 'Enter' && (event.isComposing || composingCheck)) event.preventDefault();
      };
      label.append(text);
      const submitCheck = document.createElement('button');
      submitCheck.type = 'submit'; submitCheck.textContent = '추가';
      const cancel = document.createElement('button');
      cancel.type = 'button'; cancel.className = 'secondary'; cancel.textContent = '닫기';
      add.onclick = () => { if (!busy) { add.hidden = true; editor.hidden = false; text.focus(); } };
      const closeEditor = () => { editor.reset(); showError(''); editor.hidden = true; add.hidden = false; };
      cancel.onclick = () => { if (!busy) { closeEditor(); add.focus(); } };
      editor.onsubmit = event => {
        event.preventDefault();
        if (busy || composingCheck) return;
        const value = text.value.trim();
        if (!value || [...value].length > 120) {
          showError('하위 항목을 1~120자로 적어 주세요.');
          text.focus();
          return;
        }
        text.readOnly = true;
        void save(() => window.taskPanel.addCheck(id, value))
          .finally(() => { text.readOnly = false; });
      };
      editor.append(label, submitCheck, cancel, error); section.append(add, editor);
    }
    line.append(section);
  }
  function hideMemos() { memoResults.hidden = true; memoItems.replaceChildren(); }
  function showMemo(reply: import('../shared/memo').MemoReply) {
    hideMemos();
    if (reply.kind === 'confirm') {
      memoToken = reply.token; document.querySelector('#memo-text')!.textContent = reply.text;
      requestMessage(reply.message, false, 'info'); memoConfirmation.hidden = false; memoSave.focus();
      return;
    }
    if (reply.kind === 'message') { requestMessage(reply.message, reply.error === true, reply.error ? undefined : 'info'); input.focus(); return; }
    input.value = ''; requestId = crypto.randomUUID();
    requestMessage(reply.message);
    document.querySelector('#memo-results-title')!.textContent = reply.deletable ? '기억한 것' : '찾은 것';
    const practiceFind = guide?.stage === 'child' && guide.step === 'memo-find';
    if (practiceFind && !reply.items.some(row => row.id === guide?.targetId))
      requestMessage('체험 메모는 이 결과에 없어요. 체험에서 쓴 단어로 다시 물어봐 주세요.', false, 'info');
    for (const item of reply.items) {
      const line = document.createElement('li'); line.dataset.memo = item.id;
      const text = document.createElement('span'); text.textContent = item.text;
      const when = document.createElement('span'); when.className = 'memo-when'; when.textContent = item.when;
      line.append(text, when);
      if (practiceFind && item.id === guide?.targetId && !reply.deletable) {
        const found = guideButton('같은 메모를 찾았어요', 'listed', true);
        found.onclick = async () => {
          if (document.hidden || !line.isConnected || !line.getClientRects().length) return;
          await guideAction('listed', item.id);
          if (guide?.step === 'memo-choice') found.remove();
        };
        line.append(found);
      }
      if (reply.deletable) {
        const actions = document.createElement('div'); actions.className = 'actions';
        const ask = document.createElement('button'); ask.type = 'button'; ask.className = 'secondary'; ask.textContent = '지우기';
        // Deleting needs a second, explicit press on the same line.
        ask.onclick = () => {
          const sure = document.createElement('button'); sure.type = 'button'; sure.textContent = '정말 지우기'; sure.dataset.memoDelete = item.id;
          const keep = document.createElement('button'); keep.type = 'button'; keep.className = 'secondary'; keep.textContent = '그대로 두기';
          const note = document.createElement('span'); note.className = 'detail'; note.textContent = '이 메모를 지울까요? 되돌릴 수 없어요.';
          keep.onclick = () => { actions.replaceChildren(ask); ask.focus(); };
          sure.onclick = async () => {
            if (busy) return;
            setBusy(true);
            try { showMemo(await window.memoPanel.remove(item.id)); }
            catch { requestMessage('지우지 못했어요. 목록은 그대로예요.', true); }
            finally { setBusy(false); }
          };
          actions.replaceChildren(note, sure, keep); keep.focus();
        };
        actions.append(ask); line.append(actions);
      }
      memoItems.append(line);
    }
    memoResults.hidden = false; input.focus();
  }
  memoSave.onclick = async () => {
    if (busy || !memoToken) return;
    const token = memoToken, activeSession = session;
    cancelAutoClose(); setBusy(true);
    try {
      const reply = await window.memoPanel.confirm(token);
      if (session !== activeSession) return;
      requestMessage(reply.message, !reply.ok);
      if (reply.ok) { memoToken = undefined; memoConfirmation.hidden = true; input.value = ''; requestId = crypto.randomUUID(); }
    } catch { if (session === activeSession) requestMessage('기억했는지 확인하지 못했어요. 「기억한 것 보여 줘」로 확인해 주세요.', true); }
    finally { if (session === activeSession) { setBusy(false); if (memoToken) memoSave.focus(); else input.focus(); } }
  };
  memoEdit.onclick = () => {
    if (busy) return;
    discardDraft(); requestMessage('내용을 고친 뒤 다시 보내 주세요. 아직 저장하지 않았습니다.', false, 'info'); input.focus();
  };
  document.querySelector<HTMLButtonElement>('#memo-close')!.onclick = () => { hideMemos(); input.focus(); };
  filledInput.oninput = () => {
    clockError.hidden = true;
    filledInput.removeAttribute('aria-invalid');
  };
  filledInput.onkeydown = event => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    if (!event.repeat && !event.isComposing) void confirmPreview();
  };
  editButton.onclick = () => {
    if (busy) return;
    const message = draftTimer === 'named' ? '타이머 시작을 취소했어요.' : '내용을 수정한 뒤 다시 보내 주세요. 아직 저장하지 않았습니다.';
    discardDraft(); requestId = crypto.randomUUID(); requestMessage(message, false, 'info'); input.focus();
  };
  async function close() {
    if (busy) return;
    cancelAutoClose(); await window.timerPanel.close();
  }
  document.querySelector<HTMLButtonElement>('#close')!.onclick = () => { void close(); };
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !composing && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      if (repeatEditor.open) { if (!repeatClose.disabled) closeRepeatEditor(true); }
      else if (pageEditor.open) cancelPageEdit();
      else if (bundleEditor.open) { if (!bundleBusy) closeBundleEditor(true); }
      else if (!calendarPicker.hidden && calendarSettings.contains(document.activeElement)) calendarCancel.click();
      else if (!providerPicker.hidden && calendarSettings.contains(document.activeElement)) cancelProvider.click();
      else if (notificationGuide.open && notificationGuide.contains(document.activeElement)) closeNotificationGuide(true);
      else void close();
    }
    else cancelAutoClose();
  });
  document.addEventListener('pointerdown', cancelAutoClose);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      if (draftTimer === 'named' && !busy) discardDraft();
      clearCalendarOffer();
      // On Windows the browser can occlude the app during Google OAuth without closing the prompt.
      if (openProvider !== 'google') closeCalendarPicker();
    }
    else { void refresh(); void refreshSchedules(); }
  });
  const todaySection = document.querySelector<HTMLElement>('#today-summary')!;
  const todayTitle = document.querySelector<HTMLElement>('#today-title')!;
  const todayGroups = document.querySelector<HTMLElement>('#today-groups')!;
  let todaySignature = '';
  let todayHeadlineShown = '';
  /** One-line stand-in for the card in #result (aria-live); counts only, zero groups left out. */
  function todayHeadline(summary: import('../shared/today-summary').TodaySummary) {
    if (summary.taskError) return summary.taskError;
    if (summary.weeklyReadError) return summary.weeklyReadError;
    if (summary.empty) return summary.emptyText;
    return ([['시각 없는 할 일', summary.tasks ?? []], ['이전 날짜의 남은 할 일', summary.overdueTasks ?? []], ['확인할 일', summary.attention], [summary.upcomingLabel, summary.upcoming], ['타이머', summary.timers], [summary.doneLabel, summary.done]] as const)
      .filter(([, rows]) => rows.length).map(([label, rows]) => `${label} ${rows.length}`).join(' · ');
  }
  function showToday(summary: import('../shared/today-summary').TodaySummary) {
    todayGeneration++;
    // Keep the one-line summary in #result in step with the card, but only when the counts change
    // and only while the line still shows our earlier summary (never over another message).
    const headline = todayHeadline(summary);
    if (todayHeadlineShown && headline !== todayHeadlineShown && result.textContent === todayHeadlineShown) {
      requestMessage(headline, false, summary.weeklyReadError ? 'error' : undefined); todayHeadlineShown = headline;
    }
    const focused = document.activeElement as HTMLElement | null;
    const keepFocusedSummary = todayOpen() &&
      (focused === todayTitle || Boolean(focused?.dataset.occurrenceJump || focused?.dataset.occurrence));
    if (summary.empty && !summary.done.length && !summary.weeklyLine && !keepFocusedSummary) { hideToday(); return; }
    // Like the regular list: ticking times stay out of the signature and update in place below.
    const babyGuide = guide?.stage === 'baby' ? { step: guide.step, id: guide.targetId, opened: guide.pageRequested } : null;
    const nextSignature = JSON.stringify({ ...summary, stage: state?.stage, canLinkPreparation: state?.canLinkPreparation, canBundleLinks: state?.canBundleLinks, babyGuide, timers: summary.timers.map(({ remaining, ...row }) => row),
      next: summary.next && { key: summary.next.key, label: summary.next.label } });
    todaySection.hidden = false;
    if (nextSignature !== todaySignature) renderToday(summary, nextSignature);
    for (const row of summary.timers) {
      const span = todayGroups.querySelector<HTMLElement>(`[data-today-remaining="${row.key}"]`);
      if (span) span.textContent = ` · 남은 시간 ${row.remaining}`;
    }
    const next = document.querySelector<HTMLElement>('#today-next')!;
    next.hidden = !summary.next;
    document.querySelector<HTMLElement>('#today-next-left')!.textContent = summary.next?.left ?? '';
  }
  function renderToday(summary: import('../shared/today-summary').TodaySummary, nextSignature: string) {
    todaySignature = nextSignature;
    document.querySelector<HTMLElement>('#today-next-label')!.textContent = summary.next?.label ?? '';
    todayTitle.textContent = summary.title;
    const date = document.querySelector<HTMLElement>('#today-date')!;
    date.textContent = summary.dateLabel;
    date.hidden = !summary.dateLabel;
    const drafts = new Map<string, CheckEditorDraft>();
    for (const text of todayGroups.querySelectorAll<HTMLInputElement>('.task-checklist form:not([hidden]) input')) {
      const key = text.closest<HTMLElement>('[data-today]')?.dataset.today;
      if (key) drafts.set(key, { text: text.value, start: text.selectionStart, end: text.selectionEnd, direction: text.selectionDirection });
    }
    const focusedOccurrence = (document.activeElement as HTMLElement | null)?.dataset.occurrenceJump;
    let replacementJump: HTMLButtonElement | undefined;
    todayGroups.replaceChildren();
    if (summary.empty && !summary.done.length && !summary.weeklyLine) {
      const empty = document.createElement('p');
      empty.textContent = summary.emptyText;
      todayGroups.append(empty);
    }
    if(summary.taskError) { const warning=document.createElement('p');warning.textContent=summary.taskError;todayGroups.append(warning); }
    if (summary.weeklyReadError) {
      const warning = document.createElement('p');
      warning.textContent = summary.weeklyReadError;
      todayGroups.append(warning);
    }
    for (const [label, rows] of [['시각 없는 할 일', summary.tasks ?? []], ['이전 날짜의 남은 할 일', summary.overdueTasks ?? []], ['확인할 일', summary.attention], [summary.upcomingLabel, summary.upcoming], ['타이머', summary.timers], [summary.doneLabel, summary.done]] as const) {
      if (!rows.length) continue;
      const heading = document.createElement('h3'); heading.textContent = `${label} ${rows.length}`;
      const list = document.createElement('ul');
      for (const row of rows) {
        const line = document.createElement('li'); line.dataset.today = row.key;
        const time = document.createElement('span'); time.className = 'today-time'; time.textContent = row.time;
        const title = document.createElement('strong'); title.textContent = row.title;
        const note = document.createElement('span'); note.className = 'detail'; note.textContent = ` · ${row.note}`;
        line.append(time, title, note);
        const practice = guide?.stage === 'baby' && row.key === `task:${guide.targetId}` && row.note !== '할 일 · 완료'
          ? guide.step : undefined;
        if (practice && ['task-list', 'page-link', 'page-open', 'task-complete'].includes(practice)) {
          line.dataset.guideTarget = '';
          const label = document.createElement('span');
          label.className = 'detail'; label.textContent = ' · 체험 할 일'; line.append(label);
          if (practice === 'task-list') {
            const found = guideButton('이 할 일을 찾았어요', 'listed', true);
            found.dataset.guideNext = '';
            found.onclick = () => {
              if (!document.hidden && line.isConnected && line.getClientRects().length) void guideAction('listed', row.key.slice(5));
            };
            const controls = document.createElement('div'); controls.className = 'actions'; controls.append(found); line.append(controls);
          } else if (practice === 'task-complete') taskActions(line, row, true);
          else if (practice === 'page-link' || practice === 'page-open') addLinkActions(line, 'task', row.key.slice(5), row.title, row, practice);
        } else {
          if (row.checklist !== undefined && (row.checklist.length || row.note !== '할 일 · 완료')) taskChecklist(line, row, drafts.get(row.key));
          if (row.kind === 'task' && row.note !== '할 일 · 완료') taskActions(line, row);
          if (state?.stage === 'baby' && row.kind !== 'timer') {
            const controls = addLinkActions(line, row.kind, row.key.slice(row.kind.length + 1), row.title, row);
            if (row.occurrenceKey) {
              const occurrence = row.occurrenceKey;
              const jump = document.createElement('button');
              jump.type = 'button'; jump.className = 'secondary'; jump.textContent = '목록에서 보기';
              jump.dataset.occurrenceJump = occurrence;
              jump.setAttribute('aria-label', `목록에서 보기 · ${row.title} · ${row.time} · ${row.note}`);
              jump.onclick = () => {
                if (busy || !jump.isConnected) return;
                cancelAutoClose(); savedResult = undefined;
                if (occurrenceFeedback && result.textContent === occurrenceFeedback) message(todayHeadlineShown, false, 'info');
                occurrenceFeedback = '';
                requestedOccurrence = occurrence;
                void refresh();
              };
              controls.prepend(jump);
              if (occurrence === focusedOccurrence) replacementJump = jump;
            }
          }
        }
        if (row.remaining !== undefined) {
          const left = document.createElement('span'); left.className = 'detail today-remaining'; left.dataset.todayRemaining = row.key;
          line.append(left);
        }
        list.append(line);
      }
      todayGroups.append(heading, list);
    }
    if (summary.weeklyLine) {
      const footer = document.createElement('p');
      footer.id = 'today-weekly-line';
      footer.className = 'detail';
      footer.textContent = summary.weeklyLine;
      todayGroups.append(footer);
    }
    if (focusedOccurrence) (replacementJump ?? todayTitle).focus();
  }
  const morningExplanation = document.querySelector<HTMLElement>('#morning-explanation')!;
  const eveningExplanation = document.querySelector<HTMLElement>('#evening-explanation')!;
  function hideToday() { requestedOccurrence = undefined; morningExplanation.hidden = true; eveningExplanation.hidden = true; todayClosedGeneration++; todayGeneration++; todayHeadlineShown = ''; todaySection.hidden = true; todaySignature = ''; todayGroups.replaceChildren(); }
  document.querySelector<HTMLButtonElement>('#today-close')!.onclick = () => {
    hideToday(); input.focus();
    settingsIntroScreen = true;
    void offerSettingsIntroduction().catch(() => {});
  };
  window.timerPanel.onClose(() => {
    hideToday(); resetInput(); clearSettingsIntroduction(); settingsIntroScreen = false;
    setSettingsMode(false); inputOpened = false; closeNotificationGuide();
  });
  async function openGuidedToday(guide: number | 'evening') {
    const openingSession = session;
    const openingGeneration = todayGeneration;
    const openingText = input.value;
    try {
      const { today } = await window.todayPanel.read();
      if (session !== openingSession || todayGeneration !== openingGeneration ||
          !inputOpened || document.hidden || busy || input.value !== openingText) return;
      showToday(today);
      const headline = todayHeadline(today);
      requestMessage(headline); todayHeadlineShown = headline;
      if (!todayOpen()) return;
      todaySection.querySelector<HTMLElement>('#today-title')?.focus({ preventScroll: true });
      todaySection.scrollIntoView({ block: 'start' });
      if (guide === 'evening') { eveningExplanation.hidden = false; return; }
      const shownGeneration = todayClosedGeneration;
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (session === openingSession && todayClosedGeneration === shownGeneration && inputOpened && !document.hidden && todayOpen()) {
          void window.todayPanel.morningViewed(guide).then(explain => {
            if (explain && session === openingSession && todayClosedGeneration === shownGeneration && !document.hidden && todayOpen())
              morningExplanation.hidden = false;
          }).catch(() => {});
        }
      }));
    } catch { /* The regular input window remains available. */ }
  }
  function setSettingsMode(visible: boolean) {
    settingsMode = visible;
    settingsViewVersion++;
    document.querySelector('main')!.toggleAttribute('data-settings', visible);
    settingsHeading.hidden = !visible;
    settingsActions.hidden = !visible;
    calendarReadVersion++;
    closeCalendarPicker();
    closeNotificationGuide();
    calendarSettings.open = false;
    notificationGuide.hidden = true; calendarSettings.hidden = true;
    notificationChecked = false;
    notificationSummary.textContent = '';
    notificationStatus.textContent = '알림 허용 상태를 확인할 수 있어요.';
    notificationRecheck.removeAttribute('aria-disabled');
    notificationSettings.removeAttribute('aria-disabled');
    calendarConnectionResult.textContent = ''; calendarStatus.textContent = '';
    clearSettingsIntroduction();
  }
  async function showSettings(section: SettingsSection) {
    setSettingsMode(true);
    settingsIntroScreen = false;
    settingsHeading.querySelector('h1')?.focus();
    const view = settingsViewVersion;
    const [enabled] = await Promise.all([window.notificationGuidance.available().catch(() => false), refreshCalendar()]);
    if (!settingsMode || view !== settingsViewVersion) return;
    notificationGuide.hidden = !enabled;
    if (section === 'calendar' && !calendarSettings.hidden) calendarSettings.open = true;
    if (section === 'notifications' && enabled) notificationGuide.open = true;
  }
  window.timerPanel.onOpen((todayGuide, section) => {
    inputOpened = true;
    cancelAutoClose();
    if (section) { void showSettings(section).catch(() => {}); return; }
    if (settingsMode) setSettingsMode(false);
    settingsIntroScreen = todayGuide === undefined;
    if (!busy && !draftId) requestMessage(idleMessage);
    if (todayGuide !== undefined) void openGuidedToday(todayGuide);
    else if (!input.disabled && !document.querySelector('dialog[open]')) {
      input.focus({ preventScroll: true });
      window.scrollTo(0, 0);
    }
    void readGuide().then(offerSettingsIntroduction).catch(() => {});
    void refresh(); void refreshSchedules();
  });
  window.onboarding.subscribe(() => { if (!settingsMode) void readGuide().then(offerSettingsIntroduction).catch(() => {}); });
  void readGuide().catch(() => {});
  window.assistantPanel.subscribe(() => { void refresh(); });
  setInterval(() => { if (!document.hidden) void refresh(); }, 1000);
  window.timerPanel.subscribe(() => { void refresh(); });
  window.schedulePanel.subscribe(() => { void refreshSchedules(); });
  void refresh(); void refreshSchedules();
})();
