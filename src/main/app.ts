import { PreparationService } from '../assistant/preparation';
import { appleInterpretation } from './apple-interpretation';
import { OnDeviceInterpretation } from '../assistant/on-device-interpretation';
import { EggOnboarding } from './egg-onboarding';
import { ChildOnboarding } from './child-onboarding';
import { BabyOnboarding } from './baby-onboarding';
import { OnboardingRepository } from '../storage/onboarding-repository';
import type { EveningSlot, Growth, GrowthStage } from '../pet/growth';
import type { MorningHistory } from '../pet/morning-guidance';
import { QuietMode } from '../pet/quiet-mode';
import { PetVisibility, noticeVisibilityKey } from '../pet/pet-visibility';
import { PetVisibilityRepository } from '../storage/pet-visibility-repository';
import { taskDate } from '../shared/task';
import { TaskService } from '../assistant/tasks';
import { AppleCalendarService } from '../assistant/apple-calendar';
import { macAppleCalendar } from './apple-calendar';
import { desktopGoogleCalendar } from './google-calendar-desktop';
import { PanelController } from '../assistant/panel-controller';
import { FollowupService, freshSnoozeDue } from '../assistant/followup';
import { FollowupRepository } from '../storage/followup-repository';
import { selectMenuTimer, formatMenuTimer } from '../shared/timer';
import { createResultCardWindow } from './result-card-window';
import { notificationQueue } from './notification-queue';
import { Notification } from 'electron';
import type { FollowupNotice } from '../shared/followup';
import { requestSnack } from './snack-flow';
import { BabyLifeRepository } from '../storage/baby-life-repository';
import { GrowthRepository } from '../storage/growth-repository';
import { MemoService } from '../assistant/memos';
import { QueryPhraseService } from '../assistant/query-phrases';
import { app, dialog, Menu, nativeImage, powerMonitor, shell, Tray, BrowserWindow, type MenuItem } from 'electron';
import { openEggLife } from '../storage/egg-life-repository';
import { createGrowthScene, type GrowthSceneController } from './growth-scene';
import { cancelChildSnooze, checkChildSnooze, connectChildAsks, connectMorningGuidance, connectGrowthScene, createPetWindow, initialPosition, placeBabyAfterHatch, queueChildSnooze, recordPetDiagnostic, refreshBabyPresentation, showChildSnoozeGesture, showPetWithEntrance } from './windows';
import { TimerRepository } from '../storage/timer-repository';
import { TimerService } from '../assistant/timer';
import { ReminderService, type NotifySchedule } from '../assistant/reminders';
import { ScheduleRepository } from '../storage/schedule-repository';
import { scheduleNotifications, timerNotifications } from './notifications';
import { createNotificationGuidance } from './notification-guidance';
import { NotificationIntroduction } from './notification-introduction';
import { createPromptWindows } from './prompt-window';
import { loadOrCreateEgg, PetStorageError } from '../storage/pet-repository';
import { LifecycleRepository } from '../storage/lifecycle-repository';
import { createHatchWindow } from './hatch-window';
import { DEFAULT_HATCH_READINESS_POLICY, type HatchReadinessPolicy } from '../pet/lifecycle';
import { RefreshGate } from './refresh-gate';
import { createSnapshot, pruneSnapshots, snapshotDue, SnapshotError, upgradePending, type SnapshotReason } from '../storage/snapshots';

// Test entry points call this same startup with isolated userData and hidden windows.
// No test settings or storage paths are exposed to the renderer.
const launchedAt = performance.now();

export function startJarvis(options: {
  show?: boolean;
  /** Main-only optional geometry for isolated appearance trials. */
  appearanceTrial?: import('./windows').PetAppearanceTrial;
  notifySchedule?: NotifySchedule;
  wifiMonitor?: import('./wifi-path-monitor').WifiPathMonitor;
  /** Override the approved product policy only in isolated main-process checks. */
  hatchPolicy?: HatchReadinessPolicy;
  eggNow?: () => number;
  onReady?: (win: BrowserWindow) => Promise<void>;
  onFailure?: (code: string) => void;
} = {}): void {
  const show = options.show ?? true;
  const hatchPolicy = options.hatchPolicy ?? DEFAULT_HATCH_READINESS_POLICY;
  app.setName('누비달');
  let tray: Tray | undefined;
  let win: BrowserWindow | undefined;
  let cleanupTimers: (() => void) | undefined;
  let hatch: Awaited<ReturnType<typeof createHatchWindow>> | undefined;
  let hatching = false;
  let quitting = false;
  let currentStage: 'egg' | 'baby' = 'egg';
  let guide: EggOnboarding | undefined;
  let childGuide: ChildOnboarding | undefined;
  let babyGuide: BabyOnboarding | undefined;
  let interruptGuide = () => {};
  let syncHatch = async () => {};
  let hatchHasStarted = () => false;
  let visibility: PetVisibility | undefined;
  let refreshVisibility = () => {};
  const openHatch = () => {
    if (!show || quitting) return;
    void syncHatch().then(() => { if (hatch?.open()) interruptGuide(); })
      .catch(() => console.error('첫 만남 창 오류: HATCH_WINDOW_FAILED'));
  };
  const showPet = () => {
    if (!show || quitting) return;
    if (visibility?.hidden && currentStage === 'baby') { refreshVisibility(); return; }
    // Activation can resume a witnessed sequence, but is never its first start.
    if (hatching && hatchHasStarted()) openHatch();
    else win?.showInactive();
  };
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  const reset = () => {
    if (!win || win.isDestroyed()) return;
    cancelChildSnooze(win);
    const position = initialPosition(currentStage);
    win.setPosition(position.x, position.y);
    if (win.webContents.isCrashed()) {
      recordPetDiagnostic('pet_renderer_manual_reload');
      win.reload();
    }
    showPet();
  };
  app.on('second-instance', reset);
  app.on('activate', showPet);
  app.on('window-all-closed', () => {
    if (!quitting) recordPetDiagnostic('all_windows_closed_unexpectedly');
    app.quit();
  });
  app.on('before-quit', () => {
    recordPetDiagnostic('app_quit_requested');
    quitting = true; cleanupTimers?.(); cleanupTimers = undefined; hatch?.dispose(); tray?.destroy();
  });
  app.whenReady().then(async () => {
    app.dock?.hide();
    const userData = app.getPath('userData');
    // D-072: snapshot failures are recorded only; pet life and reminders continue.
    const snapshot = (reason: SnapshotReason) => {
      try {
        createSnapshot(userData, reason, Date.now(), app.getVersion());
        recordPetDiagnostic(`snapshot_created_${reason}`);
      } catch (error) {
        recordPetDiagnostic(`snapshot_failed_${reason}_${error instanceof SnapshotError ? error.code : 'UNKNOWN'}`);
        return;
      }
      try { pruneSnapshots(userData); } catch { recordPetDiagnostic('snapshot_prune_failed'); }
    };
    // Repositories migrate older formats while opening; keep the pre-migration state first.
    if (upgradePending(userData)) snapshot('pre-upgrade');
    // Persistence must succeed before an egg window can exist.
    let freshEgg = false;
    const pet = loadOrCreateEgg(userData, () => { freshEgg = true; });
    // Product readiness uses committed elapsed/care evidence, never the test seed.
    const lifecycle = new LifecycleRepository(app.getPath('userData'), {
      // User-selected first-name policy: trim outer whitespace, 1–20 code points.
      namePolicy: { trim: true, maxCodePoints: 20 },
    });
    let state = lifecycle.read();
    currentStage = state.stage;
    hatchHasStarted = () => lifecycle.read().completed !== null;
    const eggNow = options.eggNow ?? Date.now;
    hatching = state.ready && state.name === null;
    const baby = new BabyLifeRepository(app.getPath('userData'));
    const visibilityStore = new PetVisibilityRepository(userData);
    let visibilityFailed = false;
    try { visibility = new PetVisibility(visibilityStore.read(), hidden => visibilityStore.save(hidden)); }
    catch { visibilityFailed = true; recordPetDiagnostic('pet_visibility_read_failed'); visibility = new PetVisibility(); }
    const petVisibility = visibility;
    let foodReasons: string[] = [];
    let noticeReasons: string[] = [];
    // D-089: readiness is recorded here; the stage changes only in the witnessed scene (growth-scene.ts).
    let growth: GrowthRepository | undefined;
    let growthFailed = false;
    const growthFailure = (code: string) => { if (!growthFailed) recordPetDiagnostic(code); growthFailed = true; };
    try { growth = new GrowthRepository(app.getPath('userData')); } catch { growthFailure('growth_storage_failed'); }
    // The child's 「먼저 제안하기」 (D-089), read once a minute and on every switch; null before the child stage.
    let proposalSettings: { on: boolean; since: number } | null = null;
    let morningHistory: MorningHistory | undefined;
    let eveningSlot: EveningSlot | undefined;
    let interruptTodayGuidance = () => {};
    const quiet = new QuietMode();
    let quietStorageReported = false;
    const reportQuietStorage = () => {
      if (!quietStorageReported) recordPetDiagnostic('quiet_mode_storage_failed');
      quietStorageReported = true;
    };
    const checkpointQuiet = (force = false) => {
      try { quiet.checkpoint(force); } catch { reportQuietStorage(); }
    };
    // The child's wider reading of requests (D-091 ①) follows the same once-a-minute read; a failed read keeps the baby's.
    let childStage = false;
    let currentGrowth: Growth | null = null;
    let growthStage: GrowthStage = 'baby';
    // When the pet became a child (D-089), for its own asks; null before.
    let childSinceMs: number | null = null;
    let growthScene: GrowthSceneController | undefined;
    let aiAvailable: boolean | undefined;
    const readProposals = () => {
      try {
        const now = growth?.read() ?? null;
        currentGrowth = now;
        growthStage = now?.stage ?? 'baby';
        childStage = growthStage !== 'baby';
        morningHistory = now?.morningGuidance;
        eveningSlot = now?.eveningChecklistPending ?? now?.eveningChecklistSlot;
        proposalSettings = now && now.stage !== 'baby' ? now.proposals ?? { on: true, since: now.childSinceMs! } : null;
        childSinceMs = now && now.stage !== 'baby' ? now.childSinceMs : null;
      } catch { currentGrowth = null; proposalSettings = null; childStage = false; growthStage = 'baby'; childSinceMs = null; growthFailure('growth_read_failed'); }
    };
    readProposals();
    const proposalMessage = (on: boolean) => on ? '다시 먼저 제안할게요. 그만두려면 「제안 그만」이라고 해 주세요.'
      : '알겠어요. 먼저 제안하지 않을게요. 다시 들으려면 「제안 다시 해 줘」라고 해 주세요.';
    const switchProposals = (on: boolean): string | null => {
      if (!proposalSettings || !growth) return null;
      try { growth.setProposals(on); } catch { return '설정을 저장하지 못했어요. 잠시 뒤 다시 말해 주세요.'; }
      if (!on) interruptTodayGuidance();
      readProposals(); refreshAll(); refreshTray();
      return proposalMessage(on);
    };
    // The child's 「기억해 줘」 board (D-091 ②): its file is made on the first confirmed memo; codes only in the log.
    const memoFailures = new Set<string>();
    const memos = new MemoService(app.getPath('userData'), Date.now, () => childStage,
      code => { if (!memoFailures.has(code)) { memoFailures.add(code); recordPetDiagnostic(code); } });
    const tasks = new TaskService(userData, Date.now, () => state.stage === 'baby', recordPetDiagnostic, () => childStage);
    const canLinkPreparation = () => growthStage === 'adult' && Boolean(schedules) && !quitting;
    const preparation = new PreparationService(tasks, () => schedules?.views() ?? [], canLinkPreparation);
    const previousBabyObservation = baby.read()?.observedAtMs ?? null;
    let panels: Awaited<ReturnType<typeof createPromptWindows>> | undefined;
    let cardWindow: Awaited<ReturnType<typeof createResultCardWindow>> | undefined;
    let service: TimerService | undefined;
    let schedules: ReminderService | undefined;
    let followups: FollowupService | undefined;
    let controller: PanelController | undefined;
    let refreshAll = () => {};
    refreshVisibility = () => {
      const visible = petVisibility.update([...foodReasons, ...noticeReasons]);
      if (!show || quitting || currentStage !== 'baby' || hatching || !win || win.isDestroyed() || !petVisibility.hidden) return;
      if (visible && (process.platform !== 'darwin' || !app.isHidden()) && powerMonitor.getSystemIdleState(120) !== 'locked') {
        if (!win.isVisible()) win.showInactive();
      } else if (win.isVisible()) win.hide();
      if (!win.isVisible() && cardWindow?.win.isVisible()) cardWindow.refresh(false);
    };
    const hiddenBackend = { isSupported: () => false, create: () => { throw new Error('HIDDEN_NOTIFICATION_DISABLED'); } };
    const acknowledgeNotification = (item: {kind:'timer'|'alarm'|'reminder';id:string}, round:number) => {
      petVisibility.reveal(noticeVisibilityKey({...item, round}));
      if (controller?.acknowledge(item,round) && currentStage==='baby') panels?.hideForResult();
    };
    const guideTimer = (id: string, clicked = false) => {
      try { guide?.timerChanged(id, clicked); }
      catch { recordPetDiagnostic('onboarding_timer_observation_failed'); }
    };
    const notifications = timerNotifications(undefined, {
      ...(show ? {} : {backend:hiddenBackend}),
      onClick: item => {
        if (!item) return;
        guideTimer(item.id, true);
        acknowledgeNotification({kind:'timer',id:item.id},0);
      },
    });
    const scheduleNotices = scheduleNotifications(undefined, {
      ...(show && !options.notifySchedule ? {} : {backend:hiddenBackend}),
      onClick: item => { acknowledgeNotification({kind:item.kind,id:item.id},0); },
    });
    const followNotices = notificationQueue<FollowupNotice>(item => ({
      title: '누비달 · 다시 알려드려요', body:item.title, silent:false,
    }), undefined, {backend: show ? {isSupported:()=>Notification.isSupported(),create:values=>new Notification(values)} : hiddenBackend,
      onClick:item=>{acknowledgeNotification(item,item.round);} });
    try {
      service = new TimerService(new TimerRepository(app.getPath('userData')),
        {wall:()=>Date.now(),monotonic:()=>performance.now()}, (report, item) => {
          if (item) guideTimer(item.id);
          notifications.notify(outcome => {
            report(outcome);
            if (item) guideTimer(item.id);
          }, item);
        }, ()=>refreshAll());
      try {
        schedules = new ReminderService(new ScheduleRepository(app.getPath('userData')),Date.now,
          options.notifySchedule ?? scheduleNotices.notify,()=>refreshAll(),
          { onSkippedOccurrences:(_id,skipped)=>recordPetDiagnostic(`recurrence_missed_skipped:${skipped}`), child:()=>childStage,
            openRepeatPage: async url => {
              if (!show || quitting || currentStage !== 'baby' || powerMonitor.getSystemIdleState(120) === 'locked')
                throw new Error('REPEAT_PAGE_UNAVAILABLE');
              await shell.openExternal(url);
            } });
      } catch {
        console.error('알람 저장소 오류: SCHEDULE_STORAGE_FAILED');
        if (show) dialog.showErrorBox('알람을 열지 못했습니다','기존 알람 자료는 보존합니다. 타이머는 계속 사용할 수 있습니다.');
      }
      const followupStore = new FollowupRepository(userData);
      followups = new FollowupService(followupStore,Date.now,()=>refreshAll(), (key, count) => {
        const current = followups;
        if (!show || quitting || !win || growthStage !== 'child' || quiet.active || !current ||
            (count !== 1 && count !== 2)) return;
        queueChildSnooze(win, count, () => current.awaitingResult(key));
      });
      try { quiet.restore(followupStore); } catch { reportQuietStorage(); }
      controller = new PanelController(service,schedules,followups,()=>state.stage,()=>refreshAll(),
        async ()=>state.stage==='baby' ? requestSnack(baby,panels?.prompt,show,{source:'input',record:recordPetDiagnostic}) : {ok:false,message:'아기가 된 뒤에 간식을 줄 수 있어요.'});
      controller.allowProposals(() => proposalSettings, now => morningHistory?.shownOn === taskDate(now),
        () => !quiet.active && !petVisibility.hidden);
      controller.allowCards(row => petVisibility.allows(noticeVisibilityKey(row)));
      controller.sync();
      baby.setAttention(controller.attention(childStage));
    } catch {
      service?.dispose(); service=undefined; schedules?.dispose(); schedules=undefined; followups?.dispose(); followups=undefined;
      console.error('입력 저장소 오류: ASSISTANT_STORAGE_FAILED');
      if (show) dialog.showErrorBox('입력을 열지 못했습니다','기존 저장 자료를 보존한 채 입력 기능을 멈췄습니다.');
    }
    const life = openEggLife(app.getPath('userData'), eggNow);
    let refreshTray = (_guideOnly = false) => {};
    const checkpoint = () => {
      try {
        if (!state.ready) {
          state = lifecycle.prepareIfReady(hatchPolicy, eggNow());
        }
        hatching = state.ready && state.name === null;
        if (state.name !== null) {
          try { growth?.prepareIfReady(); } catch { growthFailure('growth_readiness_failed'); }
          readProposals();
        }
        // Readiness never opens a scene or records a witness. Only the user's
        // tray request starts the existing explicitly paced sequence.
        if (!quitting) {
          void syncHatch().catch(() => console.error('첫 만남 창 오류: HATCH_WINDOW_FAILED'));
          refreshTray();
        }
      } catch { console.error('알 생활 저장 실패: WRITE_FAILED'); }
    };
    checkpoint();
    const timer = setInterval(checkpoint, 60_000);
    powerMonitor.on('resume', checkpoint);
    // One daily snapshot when due; after sleep only the latest state is copied once.
    const dailySnapshot = () => { if (!quitting && snapshotDue(userData, Date.now())) snapshot('daily'); };
    dailySnapshot();
    const snapshotTimer = setInterval(dailySnapshot, 10 * 60_000);
    powerMonitor.on('resume', dailySnapshot);
    app.once('will-quit', () => {
      clearInterval(timer); powerMonitor.removeListener('resume', checkpoint);
      clearInterval(snapshotTimer); powerMonitor.removeListener('resume', dailySnapshot);
      syncHatch = async () => {}; refreshTray = () => {};
      checkpoint(); growthScene?.dispose(); life.close(); lifecycle.close(); baby.close(); growth?.close();
      // Assistant stores were closed in before-quit; copy the final committed state.
      snapshot('quit');
    });
    win = await createPetWindow(pet, show && (state.stage !== 'baby' || !petVisibility.hidden) && (!hatching || state.completed === null), kind => {
      // Waiting for an explicit start is still egg life; readiness is not a care lock.
      if (lifecycle.read().completed !== null) throw new Error('EGG_CARE_ENDED');
      life.care(kind);
      checkpoint();
    }, () => ({ ...pet, stage: state.stage, birthColor: state.birthColor, ...(state.name !== null ? { name: state.name } : {}) }), baby,
    () => panels?.open(), () => !quitting, show ? async () => {
      const reply=await requestSnack(baby,win,true,{source:'dock',record:recordPetDiagnostic});
      if(!reply.handled && win && !win.isDestroyed()) await dialog.showMessageBox(win,{type:reply.ok?'info':'warning',title:'휴지통 간식',message:reply.message,buttons:['확인']});
    } : undefined, previousBabyObservation, undefined, options.appearanceTrial,
    () => growthStage, quiet, show && options.wifiMonitor ? { monitor: options.wifiMonitor } : undefined,
    { hidden: () => petVisibility.hidden, life: view => {
      foodReasons = [...(view.offerId ? [`food:${view.offerId}`] : []), ...(view.meal ? [`meal:${view.meal.id}`] : [])];
      refreshVisibility();
    } });
    refreshVisibility();
    // D-089 (4): the child's own asks. Quiet while the input window or a result card is open.
    if (growth) {
      const store = growth;
      connectChildAsks(win, {
        child: () => childSinceMs !== null && state.orbId ? { childSinceMs, orbId: state.orbId } : null,
        busy: () => Boolean(panels?.prompt.isVisible() || cardWindow?.win.isVisible()),
        history: since => store.askHistory(since), evidence: now => store.askEvidence(now), record: record => store.recordAsk(record),
      });
      // D-089 (2): omen → invite card or menu → the witnessed scene → the first card. Saving re-reads growth everywhere.
      growthScene = createGrowthScene(win, store, {
        openChildGuide: () => panels?.openGuide('child', true),
        preparation: { offer: () => preparation.offer(), answer: (offer, yes) => {
          if (quiet.blocksOffers || proposalSettings?.on !== true || quitting)
            return { ok: false, message: '지금은 제안에 응답할 수 없어요.' };
          return preparation.answer(offer, yes);
        } },
        focusAdultCards: show,
        presentationAllowed: () => !petVisibility.hidden,
        automaticState: show ? () => petVisibility.hidden ? null : currentGrowth : undefined,
        adultOffersAllowed: () => !quiet.blocksOffers && !petVisibility.hidden && !quitting && !panels?.prompt.isVisible() &&
          !panels?.notice.isVisible() && !cardWindow?.win.isVisible(),
        aiNotice: {
          pending: () => aiAvailable === true && childGuide?.needsAIExplanation === true,
          displayed: () => childGuide?.showAIExplanation() ?? false,
        },
        changed: () => { if (growthScene?.busy()) interruptGuide(); readProposals(); if (win && !win.isDestroyed()) refreshBabyPresentation(win); refreshAll(); refreshTray(); },
      });
      connectGrowthScene(win, growthScene);
    }
    win.on('closed', () => {
      if (!quitting) recordPetDiagnostic('pet_window_closed_unexpectedly');
      app.quit();
    });
    let creatingHatch: Promise<void> | undefined;
    syncHatch = () => {
      if (quitting || !hatching || hatch) return Promise.resolve();
      if (creatingHatch) return creatingHatch;
      creatingHatch = createHatchWindow(lifecycle, win!, show, (saved, babyPosition) => {
        state = saved;
        currentStage = saved.stage;
        hatching = false;
        placeBabyAfterHatch(win!, babyPosition);
        // The idle pet must load its committed baby snapshot before becoming visible.
        win!.setTitle('누비달 · 아기');
        win!.webContents.once('did-finish-load', showPet);
        win!.reload();
        refreshAll();
      }).then(created => {
        if (quitting) created.dispose();
        else hatch = created;
      }).finally(() => { creatingHatch = undefined; });
      return creatingHatch;
    };
    await syncHatch();
    const aiProvider = appleInterpretation(app.isPackaged ? process.resourcesPath : undefined);
    let checkingAI = false;
    const setAIAvailability = (available: boolean) => {
      if (aiAvailable === available) return;
      aiAvailable = available;
      growthScene?.refreshAIIntroduction();
      if (!quitting) refreshTray(true);
    };
    const checkAI = async () => {
      if (!show || !childStage || quitting || checkingAI) return;
      checkingAI = true;
      try { setAIAvailability(await aiProvider.available(AbortSignal.timeout(5000))); }
      finally { checkingAI = false; }
    };
    const ai = new OnDeviceInterpretation(aiProvider,
      () => show && !quitting && childStage && aiAvailable !== false && childGuide?.aiHelp === true,
      code => {
        recordPetDiagnostic(code);
        if (code === 'interpretation_ai_unavailable') setAIAvailability(false);
        if (code === 'interpretation_ai_used') setAIAvailability(true);
      });
    const switchAI = (on: boolean) => {
      if (!childStage || !childGuide) return null;
      if (!childGuide.setAIHelp(on)) return { ok: false, message: 'AI 도움 설정을 저장하지 못했어요.' };
      if (!on) ai.cancel();
      else void checkAI();
      growthScene?.refreshAIIntroduction();
      refreshTray(true);
      return { ok: true, message: on ? 'AI 도움을 켰어요. 이 Mac에서 쓸 수 있을 때 요청 해석을 도울게요.' : 'AI 도움을 껐어요.' };
    };
    if (service && controller && followups) {
      const timerService=service, results=followups, joined=controller;
      cardWindow=await createResultCardWindow(win);
      const guideStore = new OnboardingRepository(userData);
      const guideAvailable = () => !quitting && !hatch?.busy() && !growthScene?.busy();
      const guideChanged = () => { panels?.guideChanged(); refreshTray(true); };
      const guideFailure = () => recordPetDiagnostic('onboarding_storage_failed');
      try {
        guide = new EggOnboarding(guideStore, freshEgg, {
          timer: id => timerService.record(id),
          schedule: id => schedules?.oneTimeRecord(id),
          cancel: action => joined.action(action),
          awaitingResult: (kind, id) => results.awaitingResult({ kind, id }),
          available: () => state.stage === 'egg' && guideAvailable(),
          atEggStage: () => state.stage === 'egg',
          changed: guideChanged,
          failure: guideFailure,
        });
      } catch { guideFailure(); }
      try {
        babyGuide = new BabyOnboarding(guideStore, tasks, () => state.stage === 'baby' && !childStage && guideAvailable(),
          guideChanged, guideFailure);
      } catch { guideFailure(); }
      try {
        childGuide = new ChildOnboarding(guideStore, id => schedules?.oneTimeRecord(id), memos,
          () => growthStage === 'child' && guideAvailable(), guideChanged, guideFailure, () => childStage && !quitting);
      } catch { guideFailure(); }
      const calendarDirectory = app.getPath('userData');
      const appleCalendar = show && (process.platform === 'darwin' || process.platform === 'win32')
        ? new AppleCalendarService(calendarDirectory, {
          ...(process.platform === 'darwin' && app.isPackaged ? { icloud: macAppleCalendar() } : {}),
          google: desktopGoogleCalendar(calendarDirectory),
        }, (key, event) => {
          if (event.kind === 'timed' && key.startsWith('schedule-')) {
            const row = schedules?.oneTimeRecord(key.slice('schedule-'.length));
            return row !== undefined && row.status !== 'cancelled' && row.content === event.title &&
              row.dueAt === event.at && row.timeZone === event.timeZone;
          }
          if (event.kind === 'all-day' && key.startsWith('task-')) {
            const row = tasks.record(key.slice('task-'.length));
            return row !== undefined && row.status !== 'cancelled' && row.text === event.title && row.date === event.date;
          }
          return false;
        })
        : undefined;
      const notificationIntroduction = new NotificationIntroduction(userData);
      panels = await createPromptWindows(service,show,schedules,command=>{
        if (state.stage!=='baby' || !state.name) return null;
        baby.apply(command); refreshBabyPresentation(win!);
        return '아기의 몸짓과 감정구슬을 봐 주세요.';
      }, {card:cardWindow.win,cardPage:cardWindow.page,api:{
        read:async()=>joined.state(),action:action=>{
          if (action.type === 'ack') {
            const row = followups?.records().find(row => row.kind === action.kind && row.id === action.id);
            if (row) petVisibility.reveal(noticeVisibilityKey(row));
          }
          return joined.action(action);
        },
        submitTimer:async(id,input,mode,replace)=>joined.submitTimer(id,input,mode,replace),
        snack:()=>joined.snack(),
        editPreview:async(token,input)=>joined.editPreview(token,input),applyEdit:async(token,keys)=>joined.applyEdit(token,keys),
      },discardRepeatTime:()=>joined.discardRepeatTime(),
        namedTimersAvailable: () => state.stage === 'baby' && !hatching && !quitting,
        today:(question, remainingTasks)=>question===undefined?joined.todaySnapshot():joined.todayFor(question, remainingTasks),
        proposals:switchProposals,memos,tasks,preparation,canLinkPreparation,
        queryPhrases: growth && new QueryPhraseService(growth, () => childStage && !quitting),
        quiet: command => {
          if (state.stage !== 'baby') return { ok: false, message: '아기가 된 뒤에 조용히 모드를 쓸 수 있어요.' };
          let reply: ReturnType<QuietMode['apply']>;
          try { reply = quiet.apply(command); }
          catch { reportQuietStorage(); return { ok: false, message: '조용히 모드 변경을 저장하지 못했어요. 다시 시도해 주세요.' }; }
          if (reply.ok) {
            if (quiet.active) { interruptTodayGuidance(); cancelChildSnooze(win!); }
            refreshBabyPresentation(win!);
            refreshAll();
          }
          return reply;
        },
        guide, babyGuide, childGuide,
        ai: { interpreter: ai, toggle: switchAI },
        appleCalendar: appleCalendar && { service: appleCalendar, available: () => state.stage === 'baby' && !hatching && !quitting, child: () => childStage },
        pages:{read:target=>joined.readPage(target),save:(target,url,autoOpen)=>joined.savePage(target,url,autoOpen)},
        apps:{readApp:target=>joined.readApp(target),saveApp:(target,link,expected)=>joined.saveApp(target,link,expected)},
        bundles:{readBundle:target=>joined.readBundle(target),changeBundle:(target,revision,change)=>joined.changeBundle(target,revision,change)},
        notificationGuidance: { ...createNotificationGuidance(),
          introduction: notificationIntroduction,
          available: () => show && process.platform === 'darwin' && app.isPackaged && state.stage === 'baby' && !hatching && !quitting } });
      interruptGuide = () => {
        const hidEgg = guide?.hide();
        const hidBaby = babyGuide?.hide();
        const hidChild = childGuide?.hide();
        if (hidEgg || hidBaby || hidChild) panels?.hideForResult();
      };
      joined.useTasks(tasks);
      if (growth && show) {
        const store = growth;
        const promptWindows = panels;
        const resultWindow = cardWindow.win;
        let morningFailure = false;
        let eveningFailure = false;
        interruptTodayGuidance = connectMorningGuidance(win, {
          settings: () => proposalSettings,
          history: () => morningHistory,
          eligible: now => joined.morningEligible(now),
          save: history => { morningHistory = store.recordMorningGuidance(history).morningGuidance; },
          busy: () => Boolean(BrowserWindow.getFocusedWindow() || promptWindows.prompt.isVisible() || resultWindow.isVisible()),
          openToday: viewed => promptWindows.open(viewed),
          evening: {
            enabled: () => proposalSettings?.on === true,
            lastSlot: () => eveningSlot,
            eligible: now => tasks.hasRemainingChecks(now),
            reserve: slot => {
              if (!store.reserveEveningChecklistSlot(slot)) return false;
              eveningSlot = slot;
              return true;
            },
            settle: (slot, delivery) => {
              const saved = store.settleEveningChecklistSlot(slot, delivery);
              eveningSlot = saved.eveningChecklistPending ?? saved.eveningChecklistSlot;
            },
            openToday: () => promptWindows.open('evening'),
            reportFailure: () => {
              if (!eveningFailure) recordPetDiagnostic('evening_checklist_failed');
              eveningFailure = true;
            },
          },
          reportFailure: () => { if (!morningFailure) recordPetDiagnostic('morning_guidance_failed'); morningFailure = true; },
        }, launchedAt);
        promptWindows.prompt.on('show', interruptTodayGuidance);
        resultWindow.on('show', interruptTodayGuidance);
      }
      let refreshing=false;
      const glanced=new Set<string>();
      // Idle ticks skip the full refresh (and the window signals) until something shown can differ.
      const gate=new RefreshGate();
      const viewKey=()=>{
        const revision=joined.revision();
        return revision===undefined ? undefined : JSON.stringify([revision,state.stage,state.name,hatching,
          hatching ? lifecycle.read().completed : null, win?.isVisible(), cardWindow?.win.isVisible(), proposalSettings?.on, growthScene?.busy(), quiet.active, petVisibility.hidden]);
      };
      refreshAll=()=>{
        if (quitting || refreshing) return;
        refreshing=true;
        try {
          if (gate.canSkip(timerService.counting(),Date.now(),performance.now(),viewKey)) return;
          // During the growth scene the baby stays awake and is not urged; the item's own state is unchanged.
          const attention=joined.attention(childStage);
          joined.sync();
          const pending = results.records().filter(row => row.status === 'active' && row.rounds[row.round].answer === null);
          noticeReasons = pending.map(noticeVisibilityKey);
          refreshVisibility();
          // Hidden mode's exception shows the result immediately without acknowledging the banner.
          if (petVisibility.hidden) for (const row of pending) {
            if (petVisibility.allows(noticeVisibilityKey(row)) && (row.cardAt === null || row.cardAt > Date.now()))
              results.openCard(row, row.round);
          }
          if (win) checkChildSnooze(win);
          baby.setAttention(growthScene?.busy() ? {...attention,holdLife:true,level:0,intervalSeconds:60} : attention); panels?.refresh();
          const card=joined.state().card;
          cardWindow?.refresh(show && state.stage==='baby' && !hatching && card!==null &&
            (!petVisibility.hidden || petVisibility.allows(noticeVisibilityKey(card))));
          // The child glances up once when its suggestion first shows on a visible card.
          if (card?.proposal && cardWindow?.win.isVisible() && !glanced.has(`${card.kind}:${card.id}`)) {
            glanced.add(`${card.kind}:${card.id}`); win?.webContents.send('baby:proposal');
          }
          refreshTray();
          gate.shown(viewKey(),joined.nextChangeAt(),performance.now());
        } catch { gate.reset(); console.error('일정 연결 오류: ASSISTANT_REFRESH_FAILED'); }
        finally {refreshing=false;}
      };
      const tick=()=>{
        checkpointQuiet();
        try {timerService.tick();} catch {console.error('타이머 저장 오류: TIMER_TICK_FAILED');}
        try {schedules?.tick();} catch {console.error('알람 저장 오류: SCHEDULE_TICK_FAILED');}
        try {
          joined.sync();
          const notices = results.tick(dueAt => quiet.suppressesDueCue(dueAt));
          if (show && win && !petVisibility.hidden && growthStage === 'adult' && freshSnoozeDue(notices.filter(notice => !notice.quietCue), Date.now())) {
            try { showChildSnoozeGesture(win); }
            catch { recordPetDiagnostic('child_snooze_gesture_failed'); }
          }
          for (const notice of notices) followNotices.notify(notice,outcome=>results.delivery(notice,notice.round,outcome));
        } catch {console.error('재알림 저장 오류: FOLLOWUP_TICK_FAILED');}
        refreshAll();
      };
      const interval=setInterval(tick,500);
      const resume=()=>{
        quiet.resume();
        checkpointQuiet();
        try {timerService.resume();} catch {console.error('타이머 복원 오류: TIMER_RESUME_FAILED');}
        tick();
      };
      const suspend=()=>{
        quiet.suspend();
        timerService.suspend();
      };
      powerMonitor.on('suspend',suspend); powerMonitor.on('resume',resume);
      cleanupTimers=()=>{
        interruptTodayGuidance();
        if (win) cancelChildSnooze(win);
        checkpointQuiet(true);
        clearInterval(interval); powerMonitor.removeListener('suspend',suspend); powerMonitor.removeListener('resume',resume);
        notifications.dispose(); scheduleNotices.dispose(); followNotices.dispose();
        panels?.dispose();cardWindow?.dispose();timerService.dispose();schedules?.dispose();results.dispose();memos.dispose();tasks.dispose();
      };
      tick();
    } else cleanupTimers=()=>{notifications.dispose();scheduleNotices.dispose();followNotices.dispose();memos.dispose();tasks.dispose();};
    if (show) {
      tray = new Tray(nativeImage.createEmpty());
      let previousMenu = '';
      let displayed: ReturnType<typeof selectMenuTimer>;
      refreshTray = (guideOnly = false) => {
        const label = state.name ?? (hatching ? '부화 준비' : '알');
        if (!guideOnly) {
          displayed = service ? selectMenuTimer(service.views()) : undefined;
        }
        const firstOffer = !hatching && guide?.firstOfferPending;
        tray!.setTitle(displayed ? formatMenuTimer(displayed) : firstOffer ? '알 · 사용 안내' : label);
        tray!.setToolTip(`누비달 · ${label}${petVisibility.hidden ? ' · 숨김 중 · 식사와 알림 때 표시' : ''}`);
        const growthLabel=growthScene?.menuLabel() ?? null;
        const eggGuideLabel = state.stage === 'egg' ? guide?.menuLabel : undefined;
        const babyGuideLabel = state.stage === 'baby' && !childStage ? babyGuide?.menuLabel : undefined;
        const childGuideLabel = growthStage === 'child' ? childGuide?.menuLabel : undefined;
        if (childStage && aiAvailable === undefined) void checkAI();
        const aiHelp = childStage && childGuide ? childGuide.aiHelp : undefined;
        const menuKey=JSON.stringify([aiHelp, aiAvailable,label,hatching,growthStage,lifecycle.read().completed,Boolean(panels),proposalSettings?.on,growthLabel,eggGuideLabel,babyGuideLabel,childGuideLabel,petVisibility.hidden,win?.isVisible()]);
        if(menuKey===previousMenu)return;
        previousMenu=menuKey;
        const menu = Menu.buildFromTemplate([
          { label: `누비달 · ${label}`, enabled: false },
          ...(state.stage === 'baby' && !hatching ? [
            { label: visibilityFailed ? '숨김 설정을 읽지 못했어요' : petVisibility.hidden ? '펫 다시 보이기' : '펫 숨기기', enabled: !visibilityFailed, click: () => {
              try {
                petVisibility.setHidden(!petVisibility.hidden);
              } catch {
                recordPetDiagnostic('pet_visibility_save_failed');
                dialog.showErrorBox('숨김 설정을 저장하지 못했습니다', '이전 설정을 유지합니다. 저장 공간과 접근 권한을 확인한 뒤 다시 시도해 주세요.');
                return;
              }
              if (petVisibility.hidden) { interruptTodayGuidance(); cancelChildSnooze(win!); }
              else showPetWithEntrance(win);
              growthScene?.refreshVisibility();
              refreshBabyPresentation(win!); refreshVisibility(); refreshAll(); refreshTray();
            } },
            ...(petVisibility.hidden ? [
              { label: '숨김 중 · 식사와 알림 때 표시', enabled: false },
              { label: '지금 다시 숨기기', enabled: Boolean(win?.isVisible()), click: () => {
                petVisibility.setHidden(true);
                cancelChildSnooze(win!); refreshVisibility(); refreshAll(); refreshTray();
              } },
            ] : []),
          ] : []),
          { label: hatching ? (lifecycle.read().completed === null ? '부화 함께 보기' : '첫 만남 이어보기') : '펫을 처음 위치로', click: hatching ? openHatch : reset },
          { label: '입력 / 타이머', enabled: Boolean(panels), click: () => panels?.open() },
          { label: '설정', enabled: Boolean(panels) && state.stage === 'baby' && !hatching, click: () => panels?.openSettings() },
          ...(eggGuideLabel ? [{ label: eggGuideLabel, click: () => {
            if (state.stage === 'egg' && !hatch?.busy() && !growthScene?.busy()) panels?.openGuide('egg');
          } }] : []),
          ...(babyGuideLabel ? [{ label: babyGuideLabel, click: () => {
            if (state.stage === 'baby' && !childStage && !hatch?.busy() && !growthScene?.busy()) panels?.openGuide('baby');
          } }] : []),
          ...(childGuideLabel ? [{ label: childGuideLabel, click: () => {
            if (growthStage === 'child' && !growthScene?.busy()) panels?.openGuide('child');
          } }] : []),
          ...(growthLabel ? [{ label: growthLabel, enabled: !petVisibility.hidden, click: () => { growthScene?.open(); } }] : []),
          // Child only (D-089): the switch appears with the ability, never before it.
          ...(proposalSettings ? [{ label: '먼저 제안하기', type: 'checkbox' as const, checked: proposalSettings.on,
            click: () => { switchProposals(!proposalSettings!.on); } }] : []),
          ...(aiHelp === undefined ? [] : aiAvailable === true
            ? [{ label: 'AI 도움', type: 'checkbox' as const, checked: aiHelp, click: (item: MenuItem) => { switchAI(item.checked); item.checked = childGuide?.aiHelp === true; } }]
            : [{ label: aiAvailable === undefined ? 'AI 도움 확인 중…' : 'AI 도움 — 이 Mac에서는 쓸 수 없어요', enabled: false }]),
          { type: 'separator' },
          { label: '누비달 종료', click: () => app.quit() },
        ]);
        menu.on('menu-will-show', () => { void checkAI(); });
        tray!.setContextMenu(menu);
      };
      refreshTray();
      console.log('누비달: 저장된 펫 실행 중. 메뉴 막대에서 종료할 수 있습니다.');
    }
    recordPetDiagnostic('app_ready');
    await options.onReady?.(win);
  }).catch(error => {
    const code = error instanceof PetStorageError ? error.code : 'START_FAILED';
    console.error(`누비달 실행 실패: ${code}`);
    if (show) dialog.showErrorBox('알을 불러오지 못했습니다',
      '알 정보를 안전하게 저장하거나 읽을 수 없어 실행을 멈췄습니다.\n' +
      '기존 저장 파일을 삭제하거나 새 알로 바꾸지 않았습니다.\n' +
      '앱 데이터 폴더를 보존한 채 권한·저장 공간·복구 가능 여부를 확인해 주세요.\n' +
      `오류 코드: ${code}`);
    options.onFailure?.(code);
    app.exit(1);
  });
}
