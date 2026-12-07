import { EveningGuidance, type EveningSource } from '../pet/evening-guidance';
import { MorningGuidance, MORNING, type MorningSource } from '../pet/morning-guidance';
import { WifiGuidance } from '../pet/wifi-guidance';
import { WIFI_MONITOR_RETRY_MS, type WifiPathMonitor } from './wifi-path-monitor';
import { BABY_STAGE, babyApproachDuration, babyDayPeriod, babyTargetForFood, validFoodPoint, babyBodyInset as defaultBodyInset, layoutBabyAt as defaultLayout, BabyAttentionMotion,
  type BabyPosition } from '../pet/baby-life';
import type { BabyLifeRepository } from '../storage/baby-life-repository';
import { app, BrowserWindow, ipcMain, screen, powerMonitor, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { EggSnapshot } from '../shared/pet';
import { EggGesture } from './egg-gesture';
import { ChildSnoozeScene } from './child-snooze-scene';
import type { EggCareKind } from '../pet/egg-life';
import type { GrowthStage } from '../pet/growth';
import type { QuietMode } from '../pet/quiet-mode';
import { DockSnackController, dockSnackHelperPath, type DockSnackDiagnostic } from './dock-snack';
import { BabyReturnBrain, EggBrain } from '../pet/brain';
import { appendDiagnosticLine, DIAGNOSTIC_FILE } from './diagnostics-log';
import { askAllowedToday, askWeights, chooseAsk, CHILD_ASK, innateAsk, type AskEvidence, type AskKind, type AskRecord } from '../pet/child-ask';

const WIDTH = 180;
const HEIGHT = 200;
const babyFrames = new WeakMap<BrowserWindow, () => import('../pet/baby-life').BabyPresentation | null>();
const babyAnchors = new WeakMap<BrowserWindow, () => Electron.Rectangle>();
const snoozeGestures = new WeakMap<BrowserWindow, () => void>();
export function showChildSnoozeGesture(win: BrowserWindow): void { snoozeGestures.get(win)?.(); }
const childSnoozes = new WeakMap<BrowserWindow, ChildSnoozeScene>();
export function queueChildSnooze(win: BrowserWindow, count: 1 | 2, active: () => boolean): void {
  childSnoozes.get(win)?.enqueue({ count, active });
}
export function checkChildSnooze(win: BrowserWindow): void { childSnoozes.get(win)?.check(); }
export function cancelChildSnooze(win: BrowserWindow): void { childSnoozes.get(win)?.cancel(); }
/** Main-owned card modules can position against the painted body without duplicating its layout. */
/** Emitted on the pet window once a user drag has moved the baby to a new place. */
export const BABY_DRAG_ENDED = 'jarvis-baby-drag-ended';
export function babyScreenBounds(win: BrowserWindow): Electron.Rectangle | null { return babyAnchors.get(win)?.() ?? null; }
/** Use after social commands or attention updates: a repository view alone lacks window placement. */
export function refreshBabyPresentation(win: BrowserWindow) { return babyFrames.get(win)?.() ?? null; }
/** What the child's asks (D-089 (4)) need from the rest of the app; the pet window owns only the moment itself. */
export interface ChildAskSource {
  /** Null unless the pet is a child. */
  child(): { childSinceMs: number; orbId: string } | null;
  /** The input window or a result card is showing. */
  busy(): boolean;
  history(sinceMs: number): AskRecord[];
  evidence(now: number): AskEvidence;
  record(record: AskRecord): void;
  random?: () => number;
  now?: () => number;
  /** Seconds since the user's last input (default: the system's). */
  idleSeconds?: () => number;
}
const childAskSources = new WeakMap<BrowserWindow, ChildAskSource>();
type MorningWindowSource = Omit<MorningSource, 'gesture'> & {
  busy(): boolean;
  openToday(viewed: () => void): void;
  evening?: Omit<EveningSource, 'gesture'> & { openToday(): void };
  /** Main-only clocks for the isolated window tests. */
  clock?: { now(): number; elapsed(): number; idleSeconds(): number };
};
const morningConnections = new WeakMap<BrowserWindow, (source: MorningWindowSource, launchedAt: number) => () => void>();
export function connectMorningGuidance(win: BrowserWindow, source: MorningWindowSource, launchedAt = performance.now()): () => void {
  return morningConnections.get(win)!(source, launchedAt);
}
const growthScenes = new WeakMap<BrowserWindow, import('./growth-scene').GrowthSceneController>();
/** D-089 (2): the witnessed growth scene owns clicks and quiets other moments while it or its card is up. */
export function connectGrowthScene(win: BrowserWindow, scene: import('./growth-scene').GrowthSceneController): void { growthScenes.set(win, scene); }
export function connectChildAsks(win: BrowserWindow, source: ChildAskSource): void { childAskSources.set(win, source); }
const babyPlacement = new WeakMap<BrowserWindow, (position: BabyPosition) => void>();
let diagnosticStage: () => 'egg' | 'baby' = () => { throw new Error('NO_PET_WINDOW'); };
/** In-memory stage of the latest pet window for crash diagnostics; never reads storage. */
export function petStageForDiagnostics(): 'egg' | 'baby' | 'none' {
  try { return diagnosticStage(); } catch { return 'none'; }
}

/** Keep the first living frame at the exact on-screen location of the hatch art. */
export function placeBabyAfterHatch(win: BrowserWindow, position: BabyPosition) {
  babyPlacement.get(win)?.(position);
}

// Fixed event codes only: never include a pet ID, text, coordinates or a data path.
// Over the size limit the file is moved aside once (pet-diagnostics.1.log) instead of being emptied; see diagnostics-log.ts.
export function recordPetDiagnostic(event: string) {
  try {
    appendDiagnosticLine(path.join(app.getPath('userData'), DIAGNOSTIC_FILE), `${new Date().toISOString()} ${event}\n`);
  } catch { /* Diagnostics must never prevent pet startup or shutdown. */ }
}

export function showPetWithEntrance(win: BrowserWindow | undefined) {
  if (!win || win.isDestroyed() || win.isVisible()) return;
  win.webContents.send('pet:entrance', true);
  win.showInactive();
}

function stageSize(stage: 'egg' | 'baby') {
  return stage === 'baby' ? { width: BABY_STAGE.width, height: BABY_STAGE.height } : { width: WIDTH, height: HEIGHT };
}
function clampPosition(point: Electron.Point, area: Electron.Rectangle, size: { width: number; height: number }) {
  // Electron cursor, workArea and window positions all use logical pixels (DIP).
  return {
    x: Math.round(Math.max(area.x, Math.min(area.x + area.width - size.width, point.x))),
    y: Math.round(Math.max(area.y, Math.min(area.y + area.height - size.height, point.y))),
  };
}

export function initialPosition(stage: 'egg' | 'baby' = 'egg') {
  const area = screen.getPrimaryDisplay().workArea;
  const size = stageSize(stage);
  return clampPosition({ x: area.x + area.width - size.width - 48,
    y: area.y + area.height - size.height - 32 }, area, size);
}

/** Optional main-owned geometry for isolated appearance trials; ordinary startup leaves it unset. */
export interface PetAppearanceTrial {
  inset: (level: 0 | 1 | 2) => Electron.Rectangle;
  attach: (win: BrowserWindow, change: (update: () => void) => void) => void;
}

interface WifiWindowSource {
  monitor: WifiPathMonitor;
  /** A main-only clock for isolated renderer checks. */
  after?: ConstructorParameters<typeof WifiGuidance>[0]['after'];
  now?: () => number;
}

export async function createPetWindow(pet: EggSnapshot, show = true, care: (kind: EggCareKind) => void = () => {},
  currentPet: () => EggSnapshot & { name?: string | null } = () => pet, baby?: BabyLifeRepository,
  onBabyClick: () => void = () => {}, shouldRecover: () => boolean = () => true, onDockSnack?: () => Promise<unknown>, previousBabyObservation?: number | null, onDockDiagnostic?: (info: DockSnackDiagnostic) => void, appearance?: PetAppearanceTrial,
  growthStage: () => GrowthStage = () => 'baby', quiet?: QuietMode, wifiSource?: WifiWindowSource,
  visibility?: { hidden(): boolean; life(view: ReturnType<BabyLifeRepository['view']>): void }) {
  const babyBodyInset = appearance?.inset ?? defaultBodyInset;
  const layoutBabyAt = (anchor: BabyPosition, area: Electron.Rectangle, level: 0 | 1 | 2) => {
    if (!appearance) return defaultLayout(anchor, area, level);
    const body = babyBodyInset(level);
    const visible = {x: Math.max(area.x, Math.min(area.x + area.width - body.width, anchor.x)),
      y: Math.max(area.y, Math.min(area.y + area.height - body.height, anchor.y))};
    const window = {x: Math.round(Math.max(area.x, Math.min(area.x + area.width - 420, visible.x - (420-body.width)/2))),
      y: Math.round(Math.max(area.y, Math.min(area.y + area.height - 300, visible.y - (300-body.height)/2)))};
    return {window, position:{x:visible.x-window.x-body.x,y:visible.y-window.y-body.y}, visible};
  };
  const page = path.join(__dirname, '../renderer/index.html');
  const initialSize = stageSize(pet.stage);
  diagnosticStage = () => currentPet().stage;
  const win = new BrowserWindow({
    ...initialPosition(pet.stage), ...initialSize,
    title: pet.stage === 'baby' ? '누비달 · 아기' : '누비달 · 별빛 알',
    // focusable:false alone does not prevent macOS from activating the app on click.
    // A non-activating panel keeps the current app active while the egg receives mouse events.
    ...(process.platform === 'darwin' ? { type: 'panel' } : {}),
    transparent: true, backgroundColor: '#00000000', frame: false,
    hasShadow: false, resizable: false, maximizable: false, minimizable: false,
    fullscreenable: false, alwaysOnTop: true, skipTaskbar: true,
    focusable: false, acceptFirstMouse: true, show: false,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      nodeIntegration: false, contextIsolation: true, sandbox: true,
      webSecurity: true, spellcheck: false,
    },
  });

  const brain = new EggBrain({
    after(milliseconds, callback) {
      const timer = setTimeout(callback, milliseconds);
      return () => clearTimeout(timer);
    },
  }, state => {
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send('pet:state', state);
  });

  const dock = onDockSnack ? new DockSnackController({helperPath:dockSnackHelperPath(app.getAppPath()),onDiagnostic:onDockDiagnostic,nativeHandle:win.getNativeWindowHandle()}) : undefined;
  let nativePending = false;
  let nativeAttempted = false;
  let nativeStarted = false;
  const beginNativeDrag = async () => {
    if (!dock || nativePending || nativeAttempted || !drag) return;
    nativeAttempted = true; nativePending = true;
    recordPetDiagnostic('baby_drag_requested');
    const bounds = win.getBounds();
    const cursor = screen.getCursorScreenPoint();
    const anchor = visibleAnchor();
    const bodyOffset = {x:cursor.x-anchor.x,y:cursor.y-anchor.y};
    const wasVisible = win.isVisible();
    try {
      const image = await win.webContents.capturePage();
      if (!drag || win.isDestroyed()) return;
      const result = await dock.start({imagePNGBase64:image.toPNG().toString('base64'),width:bounds.width,height:bounds.height,
        hotSpotX:cursor.x-bounds.x,hotSpotY:cursor.y-bounds.y}, () => {
        nativeStarted = true; clearArm();
        recordPetDiagnostic('baby_drag_started');
        win.webContents.send('pet:native-drag-reset');
        // AppKit owns temporary opacity and restores it even before JS callbacks run.
      });
      if (win.isDestroyed()) return;
      if ('reason' in result) recordPetDiagnostic('baby_drag_' + result.reason);
      if ('screenPoint' in result) {
        if (result.kind === 'cancelled') {
          placeVisible({x:result.screenPoint.x-bodyOffset.x,y:result.screenPoint.y-bodyOffset.y});
          const movedHome=visibleAnchor(); baby!.setHome(movedHome); home=movedHome;
          win.emit(BABY_DRAG_ENDED);
        }
        // Every baby move uses the native drag; only a drop on the Dock trash is a snack request.
        recordPetDiagnostic(result.kind === 'snack-requested' ? 'dock_snack_requested' : 'baby_drag_moved');
      }
      // Restore before opening the normal, explicit selection/confirmation flow.
      if (nativeStarted) {
        cancelGesture(); win.webContents.send('pet:native-drag-reset');
        if(wasVisible) win.showInactive();
      }
      if(nativeStarted && lastBabyView) publishBaby(lastBabyView);
      nativePending=false; nativeStarted=false;
      if (result.kind === 'snack-requested') void onDockSnack?.().catch(()=>{
        if(!win.isDestroyed()) win.webContents.send('baby:save-failed');
      });
    } catch { if(!win.isDestroyed()) win.webContents.send('baby:save-failed'); }
    finally {
      if(!win.isDestroyed() && nativeStarted) {
        cancelGesture(); win.webContents.send('pet:native-drag-reset');
        if(wasVisible) win.showInactive();
        if(lastBabyView) publishBaby(lastBabyView);
      }
      nativePending=false; nativeStarted=false;
    }
  };
  let drag: EggGesture | undefined;
  let dragAnchor: BabyPosition | undefined;
  let armTimer: ReturnType<typeof setTimeout> | undefined;
  let strokeSampler: ReturnType<typeof setInterval> | undefined;
  let recoveryTimer: ReturnType<typeof setTimeout> | undefined;
  let healthyTimer: ReturnType<typeof setTimeout> | undefined;
  let recoveryAttempts = 0;
  let recovering = false;
  const clearArm = () => {
    clearTimeout(armTimer); armTimer = undefined;
    clearInterval(strokeSampler); strokeSampler = undefined;
  };
  let ignoring = true;
  win.setIgnoreMouseEvents(true, { forward: true });
  const setInteractive = (interactive: boolean) => {
    if (ignoring === !interactive) return;
    ignoring = !interactive;
    win.setIgnoreMouseEvents(ignoring, { forward: true });
  };
  const cancelGesture = () => {
    clearArm();
    drag = undefined; dragAnchor = undefined;
    setInteractive(false);
  };
  // A new document has no pointer capture; do not leave the old gesture active.
  win.webContents.on('did-start-loading', cancelGesture);
  const recoverPosition = () => {
    if (win.isDestroyed()) return;
    childSnooze.cancel();
    if (drag) cancelGesture();
    const bounds = win.getBounds();
    const area = screen.getDisplayMatching(bounds).workArea;
    if (babyReady()) { restoreHome(); if (lastBabyView) publishBaby(lastBabyView); return; }
    const position = clampPosition(bounds, area, bounds);
    if (position.x !== bounds.x || position.y !== bounds.y) {
      win.setPosition(position.x, position.y, false);
      recordPetDiagnostic('pet_window_repositioned');
    }
  };
  screen.on('display-removed', recoverPosition);
  screen.on('display-added', recoverPosition);
  screen.on('display-metrics-changed', recoverPosition);
  const validSender = (event: IpcMainEvent | IpcMainInvokeEvent) =>
    !win.isDestroyed() && event.sender === win.webContents &&
    event.senderFrame === win.webContents.mainFrame &&
    event.senderFrame?.url === pathToFileURL(page).href;

  const hover = (event: IpcMainEvent, interactive: unknown) => {
    if (!attentionAct && !childSnooze.running && validSender(event) && typeof interactive === 'boolean' && !drag) setInteractive(interactive);
  };
  const moveCursor = () => {
    if (!drag || nativePending) return;
    // Read OS coordinates in the main process; the page cannot send arbitrary positions.
    const cursor = screen.getCursorScreenPoint();
    const dx = cursor.x - drag.cursor.x;
    const dy = cursor.y - drag.cursor.y;
    drag.move(cursor, performance.now());
    if (!drag.moved || drag.stroking) return;
    interruptTodayGuidance();
    if(babyReady() && dock && !nativeAttempted) { void beginNativeDrag(); return; }
    const area = screen.getDisplayNearestPoint(cursor).workArea;
    if (babyReady() && dragAnchor) {
      placeVisible({ x: dragAnchor.x + dx, y: dragAnchor.y + dy }, area);
      publishBaby(baby!.view(baby!.read()!));
    } else {
      const position = clampPosition({ x: drag.origin.x + dx, y: drag.origin.y + dy }, area, win.getBounds());
      win.setPosition(position.x, position.y, false);
    }
  };
  const start = (event: IpcMainEvent, ...args: unknown[]) => {
    if (!validSender(event) || args.length !== 0 || drag || nativePending || childSnooze.running) return;
    childSnooze.cancel();
    nativeAttempted=false;
    const [x, y] = win.getPosition();
    dragAnchor = babyReady() ? visibleAnchor() : undefined;
    if (babyReady() && lastBabyView?.meal) draggedMealId = lastBabyView.meal.id;
    attentionAct = null;
    drag = new EggGesture(screen.getCursorScreenPoint(), { x, y }, performance.now(), currentPet().stage === 'egg');
    armTimer = setTimeout(() => {
      if (currentPet().stage === 'egg' && drag?.arm(performance.now())) {
        win.webContents.send('egg:stroke-ready');
        // macOS can coalesce short pointer moves in a non-activating panel.
        // Sample only while a held egg is in stroke mode, never in idle life.
        strokeSampler = setInterval(moveCursor, 16);
      }
    }, 355);
    setInteractive(true);
  };
  const move = (event: IpcMainEvent | IpcMainInvokeEvent) => {
    if (!validSender(event) || !drag) return;
    moveCursor();
  };
  const end = (event: IpcMainInvokeEvent) => {
    if (!validSender(event)) return true;
    if(nativeStarted) return true;
    if(nativePending) { nativePending=false; move(event); nativePending=true; }
    else move(event);
    clearArm();
    const moved = drag?.moved ?? true;
    const kind = drag?.finish();
    if (moved && dragAnchor && babyReady()) {
      const movedHome = visibleAnchor();
      try { baby!.setHome(movedHome); home = movedHome; } catch { win.webContents.send('baby:save-failed'); }
      win.emit(BABY_DRAG_ENDED);
    }
    dragAnchor = undefined;
    drag = undefined;
    setInteractive(false);
    if (babyReady() && lastBabyView) publishBaby(lastBabyView);
    if (kind && currentPet().stage === 'egg' && brain.snapshot().behavior === 'idle') {
      try {
        care(kind); // Commit before acknowledging; failures cannot look like saved care.
        brain.touch(kind);
      } catch {
        win.webContents.send('egg:save-failed');
      }
    }
    if (moved) ask = null;
    if (kind && currentPet().stage === 'baby' && baby) {
      const scene = growthScenes.get(win);
      // The growth scene owns the moment: a click neither cares nor opens the input window.
      if (scene?.playing()) return moved;
      const guidanceCalm = lastBabyView && todayGuidanceCalm(lastBabyView);
      const now = morningClock.now();
      const eveningViewed = guidanceCalm && evening?.take(now, morningClock.elapsed());
      const viewed = guidanceCalm ? morning?.take(now) : undefined;
      const asked = ask?.kind;
      if (asked === 'touch' || asked === 'play') finishAsk('answered');
      try {
        publishBaby(baby.view(baby.apply({ type: 'touch' })));
        // 놀아 달라기 answered: play together, as a requested game (its own five-minute gap still applies).
        if (asked === 'play') publishBaby(baby.view(baby.apply({ type: 'orb' })));
      }
      catch { win.webContents.send('egg:save-failed'); }
      // From the day after readiness, once a day and not while urging or eating: the invite card instead of the input window.
      const calm = Boolean(lastBabyView && lastBabyView.attention.level === 0 && !lastBabyView.attention.holdLife && !lastBabyView.meal);
      if (eveningViewed) morningSource?.evening?.openToday();
      else if (viewed) morningSource?.openToday(viewed);
      else if (!scene?.click(calm && !quiet?.blocksOffers && !visibility?.hidden())) onBabyClick();
    }
    return moved;
  };
  const cancel = (event: IpcMainEvent) => {
    if (!validSender(event) || nativeStarted) return;
    if (drag) interruptTodayGuidance();
    cancelGesture();
  };
  const babyReady = () => Boolean(baby && currentPet().stage === 'baby' && currentPet().name);
  let babyPosition: BabyPosition = { x: BABY_STAGE.startX, y: BABY_STAGE.startY };
  let attentionAct: 'bottom' | 'cursor' | null = null;
  let bottomDirection = 1;
  let bottomHop: {startedAt:number;from:BabyPosition;to:BabyPosition} | null = null;
  let reducedMotion = false;
  let attentionLevel: 0 | 1 | 2 = 0;
  let home = baby?.readHome() ?? null;
  const attentionMotion = new BabyAttentionMotion();
  const visibleAnchor = (): BabyPosition => {
    const bounds = win.getBounds(); const inset = babyBodyInset(attentionLevel);
    return { x: bounds.x + babyPosition.x + inset.x, y: bounds.y + babyPosition.y + inset.y };
  };
  const placeVisible = (anchor: BabyPosition, area = screen.getDisplayNearestPoint(anchor).workArea) => {
    const layout = layoutBabyAt(anchor, area, attentionLevel);
    babyPosition = layout.position;
    win.setPosition(layout.window.x, layout.window.y, false);
  };
  const restoreHome = () => { if (home) placeVisible(home); };
  babyPlacement.set(win, position => {
    babyPosition = position; home = visibleAnchor();
    if (babyReady()) {
      try { baby!.setHome(home); } catch { win.webContents.send('baby:save-failed'); }
    }
  });
  babyAnchors.set(win, () => {
    const anchor = visibleAnchor(); const inset = babyBodyInset(attentionLevel);
    return { x: Math.round(anchor.x), y: Math.round(anchor.y), width: Math.ceil(inset.width), height: Math.ceil(inset.height) };
  });
  if (pet.stage === 'baby' && home) restoreHome();
  let activeMealTarget: BabyPosition | null = null;
  let draggedMealId: string | null = null;
  let lastBabyView: ReturnType<BabyLifeRepository['view']> | null = null;
  // The child's current ask (8 seconds). Not stored: an app quit in the middle leaves no record.
  let ask: { kind: AskKind; startedAt: number } | null = null;
  const finishAsk = (outcome: AskRecord['outcome']) => {
    const finished = ask; ask = null;
    if (!finished) return;
    try { childAskSources.get(win)?.record({ kind: finished.kind, outcome, atMs: finished.startedAt }); }
    catch { recordPetDiagnostic('child_ask_record_failed'); }
  };
  // Capture the saved observation before the first page read advances life.
  const returnBrain = new BabyReturnBrain(previousBabyObservation === undefined ? baby?.read()?.observedAtMs ?? null : previousBabyObservation);
  const publishBaby = (view: ReturnType<BabyLifeRepository['view']>, idleSeconds?: number) => {
    lastBabyView = view;
    const quietNow = Boolean(quiet?.active || visibility?.hidden());
    if (quietNow) {
      ask = null;
      wifi?.suppress();
    }
    if (view.meal) activeMealTarget = view.meal.kind === 'snack' || view.meal.id === draggedMealId ? babyPosition : babyTargetForFood(view.meal.x, view.meal.y);
    else if (activeMealTarget) { babyPosition = activeMealTarget; activeMealTarget = null; draggedMealId = null; }
    const reunion = returnBrain.observe(Date.now(), win.isVisible() && !win.isMinimized() && !socialSuspended && !socialLocked,
      (idleSeconds ?? powerMonitor.getSystemIdleTime()) * 1000);
    const presentation = { ...view,
      meal: view.meal && (view.meal.kind === 'snack' || view.meal.id === draggedMealId) ? { ...view.meal, x: babyPosition.x + 66, y: babyPosition.y + 78 } : view.meal,
      attention: quietNow ? { ...view.attention, level: 0 as const } : view.attention,
      position: babyPosition, reunion: reunion && !quiet?.blocksOffers && !visibility?.hidden(), attentionAct: quietNow ? null : attentionAct,
      quiet: quietNow, dragging: Boolean(drag?.moved), ask: ask?.kind ?? null,
      growth: growthStage(), birthColor: currentPet().birthColor };
    if (!win.isDestroyed()) win.webContents.send('baby:state', presentation);
    visibility?.life(view);
    return presentation;
  };
  babyFrames.set(win, () => babyReady() ? publishBaby(baby!.view(baby!.read()!)) : null);
  let socialSuspended = false;
  let socialLocked = false;
  let morningSource: MorningWindowSource | undefined;
  let morning: MorningGuidance | undefined;
  let evening: EveningGuidance | undefined;
  const interruptTodayGuidance = () => { morning?.interrupt(); evening?.interrupt(); };
  const systemClock = { now: Date.now, elapsed: () => performance.now(), idleSeconds: () => powerMonitor.getSystemIdleTime() };
  let morningClock = systemClock;
  let snoozeGestureUntil = 0;
  let rendererReady = true; // createPetWindow only returns after the first load.
  const childSnooze = new ChildSnoozeScene(win, page, () => growthStage() === 'child' && !quiet?.active && !visibility?.hidden() &&
    babyReady() && !lastBabyView?.meal && rendererReady && !win.isDestroyed() && !win.webContents.isCrashed() &&
    win.isVisible() && !win.isMinimized() && !socialSuspended && !socialLocked && !drag && !growthScenes.get(win)?.busy(),
  () => { interruptTodayGuidance(); ask = null; setInteractive(false); },
  () => recordPetDiagnostic('child_snooze_scene_failed'));
  childSnoozes.set(win, childSnooze);
  const canSendWifi = () => rendererReady && !win.isDestroyed() && !win.webContents.isCrashed() &&
    !win.webContents.isLoadingMainFrame();
  const wifiAfter: NonNullable<WifiWindowSource['after']> = wifiSource?.after ?? ((ms, callback) => {
    const timer = setTimeout(callback, ms);
    return () => clearTimeout(timer);
  });
  const wifi = wifiSource && new WifiGuidance({
    after: wifiAfter,
    now: wifiSource.now ?? systemClock.elapsed,
    quiet: () => Boolean(quiet?.active || visibility?.hidden()),
    show: () => {
      if (!canSendWifi() || !babyReady() || !win.isVisible() || win.isMinimized() || socialLocked || socialSuspended ||
          powerMonitor.getSystemIdleState(1) === 'locked') return false;
      win.webContents.send('baby:wifi-notice', true);
      return true;
    },
    hide: () => {
      if (canSendWifi()) win.webContents.send('baby:wifi-notice', false);
    },
  });
  let wifiLocked = Boolean(wifi && powerMonitor.getSystemIdleState(1) === 'locked');
  let wifiDisposed = false;
  let stopWifiMonitor: (() => void) | undefined;
  let wifiGeneration = 0;
  let wifiRetryAvailable = true;
  let cancelWifiRetry: (() => void) | undefined;
  const stopWifi = () => {
    wifiGeneration++;
    cancelWifiRetry?.();
    cancelWifiRetry = undefined;
    stopWifiMonitor?.();
    stopWifiMonitor = undefined;
    wifi?.reset();
  };
  const disposeWifi = () => { wifiDisposed = true; stopWifi(); };
  const startWifi = (retry = false) => {
    if (!wifi || !wifiSource || wifiDisposed || stopWifiMonitor || wifiLocked || socialSuspended || !babyReady() ||
        powerMonitor.getSystemIdleState(1) === 'locked') return;
    if (retry) wifiRetryAvailable = false;
    const generation = ++wifiGeneration;
    stopWifiMonitor = wifiSource.monitor(paths => {
      if (generation === wifiGeneration) wifi.observe(paths);
    }, () => {
      if (generation !== wifiGeneration) return;
      wifiGeneration++;
      wifi.reset();
      if (!wifiRetryAvailable) return;
      cancelWifiRetry = wifiAfter(WIFI_MONITOR_RETRY_MS, () => {
        stopWifi();
        startWifi(true);
      });
    });
  };
  if (wifi) app.once('before-quit', disposeWifi);
  snoozeGestures.set(win, () => {
    if (quiet?.active || visibility?.hidden() || !babyReady() || growthStage() === 'baby' || !rendererReady || win.isDestroyed() ||
        win.webContents.isCrashed() || win.webContents.isLoadingMainFrame() ||
        !win.isVisible() || win.isMinimized() || socialSuspended || socialLocked || drag ||
        growthScenes.get(win)?.busy() || powerMonitor.getSystemIdleState(MORNING.idleLimit) !== 'active') return;
    // Reuse the child's glance and orb cue. This message carries no reminder text or action.
    win.webContents.send('baby:proposal');
    // Match the renderer's glance pose and let an eligible evening offer retry after it.
    snoozeGestureUntil = morningClock.elapsed() + 1_600;
  });
  const todayGuidanceCalm = (view: ReturnType<BabyLifeRepository['view']>) =>
    !quiet?.blocksOffers && !visibility?.hidden() && rendererReady && win.isVisible() && !win.isMinimized() && !socialSuspended && !socialLocked &&
    !drag?.moved && !ask && !attentionAct && view.behavior === 'resting' && !view.meal &&
    view.social.accepting && !['away', 'chase', 'play-orb'].includes(view.social.motion ?? '') &&
    view.attention.level === 0 && !view.attention.holdLife && !morningSource?.busy() && !growthScenes.get(win)?.busy();
  morningConnections.set(win, (source, launchedAt) => {
    morningSource = source;
    morningClock = source.clock ?? systemClock;
    const active = () => Boolean(source.clock || powerMonitor.getSystemIdleState(MORNING.idleLimit) === 'active');
    const sendGesture = (token: number | null, requireReady = false): boolean => {
      if (win.isDestroyed() || win.webContents.isCrashed() ||
          (requireReady && token !== null && (!rendererReady || win.webContents.isLoadingMainFrame()))) return false;
      win.webContents.send('baby:morning', token);
      return true;
    };
    morning = new MorningGuidance({ ...source, eligible: now => active() && source.eligible(now), gesture: sendGesture },
      source.clock ? source.clock.elapsed() : launchedAt);
    const checklist = source.evening;
    if (checklist) evening = new EveningGuidance({
      ...checklist, eligible: now => active() && checklist.eligible(now), gesture: token => sendGesture(token, true),
    });
    return interruptTodayGuidance;
  });
  const morningPainted = (event: IpcMainEvent, token: unknown) => {
    if (!validSender(event) || typeof token !== 'number' || !lastBabyView || !todayGuidanceCalm(lastBabyView)) return;
    if (token < 0) evening?.painted(token);
    else morning?.painted(token);
  };
  ipcMain.on('baby:morning-painted', morningPainted);
  const interruptRendererGuidance = () => {
    childSnooze.cancel();
    rendererReady = false;
    interruptTodayGuidance();
    wifi?.suppress();
  };
  win.webContents.on('did-start-loading', interruptRendererGuidance);
  win.webContents.on('did-finish-load', () => { rendererReady = true; startWifi(); });
  win.webContents.on('render-process-gone', interruptRendererGuidance);
  const wakeTodayGuidance = () => {
    const elapsed = morningClock.elapsed();
    morning?.wake(elapsed); evening?.wake(elapsed);
  };
  const suspendSocial = () => { recordPetDiagnostic('system_suspended'); socialSuspended = true; childSnooze.cancel(); stopWifi(); tickBaby(); };
  const resumeSocial = () => {
    recordPetDiagnostic('system_resumed'); socialSuspended = false; wakeTodayGuidance();
    startWifi();
    try { recoverPosition(); } catch { recordPetDiagnostic('pet_position_recovery_failed'); }
  };
  const lockSocial = () => { recordPetDiagnostic('screen_locked'); socialLocked = true; childSnooze.cancel(); wifiLocked = true; stopWifi(); tickBaby(); };
  const unlockSocial = () => {
    recordPetDiagnostic('screen_unlocked'); socialLocked = false; wakeTodayGuidance();
    wifiLocked = false; startWifi();
    try { recoverPosition(); } catch { recordPetDiagnostic('pet_position_recovery_failed'); }
  };
  powerMonitor.on('suspend', suspendSocial); powerMonitor.on('lock-screen', lockSocial);
  powerMonitor.on('resume', resumeSocial); powerMonitor.on('unlock-screen', unlockSocial);
  const tickBaby = () => {
    if (!babyReady()) return;
    try {
      const scene = growthScenes.get(win);
      // Solo play stops while the growth scene or its card is up.
      const active = !visibility?.hidden() && win.isVisible() && !win.isMinimized() && !socialSuspended && !socialLocked && !drag && !childSnooze.running &&
        babyDayPeriod(Date.now()) === 'day' && !scene?.busy();
      const cursor = active ? screen.getCursorScreenPoint() : null;
      const bounds = win.getBounds();
      const cursorNear = Boolean(cursor && Math.hypot(cursor.x - bounds.x - babyPosition.x - 52,
        cursor.y - bounds.y - babyPosition.y - 46) <= 75);
      const view = baby!.view(baby!.apply({ type: 'tick', active, cursorNear }));
      const idleSeconds = powerMonitor.getSystemIdleTime();
      if (!childSnooze.running) stepAsk(view, idleSeconds);
      if (morning && !childSnooze.running) {
        const frame = {
          now: morningClock.now(), elapsed: morningClock.elapsed(),
          idleSeconds: morningSource?.clock ? morningClock.idleSeconds() : idleSeconds,
          screenAvailable: !socialSuspended && !socialLocked,
          calm: todayGuidanceCalm(view), pressed: Boolean(drag),
        };
        evening?.step({ ...frame, calm: frame.calm && !morning.offering }, snoozeGestureUntil);
        morning.step({ ...frame, calm: frame.calm && !evening?.offering });
      }
      // Direction is transient presentation only; cursor coordinates never enter storage.
      if (!childSnooze.running)
        win.webContents.send('baby:direction', cursor && cursor.x < bounds.x + babyPosition.x + 52 ? 'left' : 'right');
      publishBaby(view, idleSeconds);
      const omenCalm = !quiet?.blocksOffers && !visibility?.hidden() && !drag && !attentionAct && !view.meal && view.attention.level === 0 &&
        (view.behavior === 'resting' || view.behavior === 'drowsy');
      if (!childSnooze.running) scene?.tick(omenCalm, {
        calm: !scene.busy() && todayGuidanceCalm(view) && !drag && !morning?.offering && !evening?.offering &&
          !win.webContents.isCrashed() && !win.webContents.isLoadingMainFrame(),
        idleSeconds,
      });
    }
    catch { if (!win.isDestroyed()) win.webContents.send('baby:save-failed'); }
  };
  /** D-089 (4): only while the child rests awake by day and nothing else is going on. Limits and lean in child-ask.ts. */
  const stepAsk = (view: ReturnType<BabyLifeRepository['view']>, idleSeconds: number) => {
    if (quiet?.blocksOffers || visibility?.hidden()) { ask = null; return; }
    const source = childAskSources.get(win);
    const child = source?.child();
    if (!source || !child) { ask = null; return; }
    const now = source.now?.() ?? Date.now();
    const present = win.isVisible() && !win.isMinimized() && !socialSuspended && !socialLocked && babyDayPeriod(now) === 'day' &&
      (source.idleSeconds?.() ?? idleSeconds) < 120;
    // A press is how the user answers; only an actual drag ends the ask.
    const calm = present && !drag?.moved && !attentionAct && view.behavior === 'resting' && !view.meal && view.social.accepting &&
      view.social.motion !== 'chase' && view.social.motion !== 'play-orb' && view.attention.level === 0 && !view.attention.holdLife &&
      now >= child.childSinceMs + CHILD_ASK.afterChildMs && !source.busy() && !growthScenes.get(win)?.busy();
    if (ask) {
      if (now - ask.startedAt >= CHILD_ASK.durationMs) finishAsk('passed');
      // Sleep, a schedule or the user's own action took over: the ask simply ends and is not counted.
      else if (!calm) ask = null;
      return;
    }
    // The random gate first, so the store is read only about once in ten minutes.
    if (!calm || morning?.offering || evening?.offering || (source.random?.() ?? Math.random()) >= CHILD_ASK.chancePerCheck) return;
    try {
      if (!askAllowedToday(source.history(now - 24 * 60 * 60 * 1000), now)) return;
      const available: AskKind[] = view.offerId ? ['touch', 'play', 'food'] : ['touch', 'play'];
      const kind = chooseAsk(askWeights(source.evidence(now), now, innateAsk(child.orbId)), available, source.random?.() ?? Math.random());
      if (kind) ask = { kind, startedAt: now };
    } catch { recordPetDiagnostic('child_ask_read_failed'); }
  };
  let lastMotionAt = performance.now();
  const motionTimer = setInterval(() => {
    if (!babyReady() || win.isDestroyed()) return;
    try {
      const view = lastBabyView; if (!view) return;
      const now = performance.now(); const dt = Math.min(100, now - lastMotionAt); lastMotionAt = now;
      childSnooze.step(() => babyAnchors.get(win)!(), view.attention.preference, reducedMotion, dt);
      if (childSnooze.running) return;
      const quietNow = Boolean(quiet?.active || visibility?.hidden());
      const suppressed = Boolean(quietNow || reducedMotion || drag || socialSuspended || socialLocked || !win.isVisible() || win.isMinimized() || view.meal ||
        growthScenes.get(win)?.busy() ||
        powerMonitor.getSystemIdleTime() > 120);
      const acting = attentionMotion.step(now, view.attention, suppressed);
      const previous = attentionAct;
      const nextLevel = quietNow ? 0 : view.attention.level;
      const changedLevel = attentionLevel !== nextLevel;
      attentionLevel = nextLevel;
      attentionAct = acting ? view.attention.preference : null;
      if (!home) home = visibleAnchor();
      if (acting) {
        // Never steal a click or activate another app while crossing its content.
        setInteractive(false);
        const cursor = screen.getCursorScreenPoint();
        const area = screen.getDisplayNearestPoint(attentionAct === 'cursor' ? cursor : home).workArea;
        const inset = babyBodyInset(attentionLevel);
        const current = visibleAnchor();
        if (attentionAct === 'bottom') {
          if (previous !== 'bottom' || !bottomHop || now - bottomHop.startedAt >= 1000) {
            if (current.x >= area.x + area.width - inset.width - 12) bottomDirection = -1;
            else if (current.x <= area.x + 12) bottomDirection = 1;
            bottomHop = {startedAt:now,from:current,to:{
              x:Math.max(area.x,Math.min(area.x+area.width-inset.width,current.x+bottomDirection*145)),
              y:area.y+area.height-inset.height}};
          }
          // 700ms in the air, then 300ms visibly planted before the next hop.
          // Move the whole baby in one arc instead of sliding under a CSS bounce.
          const phase=Math.min(1,(now-bottomHop.startedAt)/700);
          const travel=phase*phase*(3-2*phase);
          win.webContents.send('baby:direction',bottomDirection<0?'left':'right');
          placeVisible({x:bottomHop.from.x+(bottomHop.to.x-bottomHop.from.x)*travel,
            y:bottomHop.from.y+(bottomHop.to.y-bottomHop.from.y)*phase-32*Math.sin(Math.PI*phase)},area);
        } else {
          bottomHop=null;
          const target={x:cursor.x+(cursor.x+160<area.x+area.width?90:-160),y:cursor.y+50};
          win.webContents.send('baby:direction',cursor.x<current.x+inset.width/2?'left':'right');
          const distance=Math.hypot(target.x-current.x,target.y-current.y);
          const fraction=Math.min(1,dt*.65/Math.max(1,distance));
          placeVisible({x:current.x+(target.x-current.x)*fraction,y:current.y+(target.y-current.y)*fraction},area);
        }
      } else {
        bottomHop=null;
        if (!drag && (previous || changedLevel)) restoreHome();
      }
      if (acting || previous || changedLevel) publishBaby(view);
    } catch { if (!win.isDestroyed()) win.webContents.send('baby:save-failed'); }
  }, 50);
  const babyTimer = setInterval(tickBaby, 1000);
  win.on('hide', () => {
    win.webContents.send('pet:entrance', false);
    childSnooze.cancel(); recordPetDiagnostic('pet_window_hidden'); wifi?.suppress(); tickBaby();
  });
  win.on('minimize', () => childSnooze.cancel());
  win.on('show', () => recordPetDiagnostic('pet_window_shown'));
  ipcMain.handle('baby:read', (event, ...args: unknown[]) => {
    if (!validSender(event) || args.length !== 0) throw new Error('BABY_REQUEST_DENIED');
    if (!babyReady()) return null;
    return publishBaby(baby!.view(baby!.apply({ type: 'tick' })));
  });
  ipcMain.handle('baby:feed', (event, ...args: unknown[]) => {
    const [offerId, x, y] = args;
    if (!validSender(event) || !babyReady() || args.length !== 3 || typeof offerId !== 'string' ||
      !/^food:[0-9]{1,16}$/.test(offerId) || !validFoodPoint(x, y)) throw new Error('BABY_REQUEST_DENIED');
    const approachMs = babyApproachDuration(babyPosition, x as number, y as number);
    const view = baby!.view(baby!.apply({ type: 'feed', offerId, x: x as number, y: y as number, approachMs }));
    if (view.meal) interruptTodayGuidance();
    if (ask?.kind === 'food' && view.meal) finishAsk('answered');
    return publishBaby(view);
  });
  const motionPreference = (event: IpcMainEvent, value: unknown) => {
    if (validSender(event) && typeof value === 'boolean') reducedMotion = value;
  };
  ipcMain.on('baby:reduced-motion', motionPreference);
  ipcMain.on('egg:hover', hover);
  ipcMain.on('egg:drag-start', start);
  ipcMain.on('egg:drag-move', move);
  ipcMain.handle('egg:drag-end', end);
  ipcMain.handle('pet:read-state', event => {
    if (!validSender(event)) throw new Error('Pet state request denied');
    return brain.snapshot();
  });
  ipcMain.on('egg:drag-cancel', cancel);
  ipcMain.handle('egg:snapshot', (event, ...args: unknown[]) => {
    if (!validSender(event) || args.length !== 0) throw new Error('EGG_REQUEST_DENIED');
    return currentPet();
  });
  win.on('closed', () => {
    childSnooze.cancel();
    childSnoozes.delete(win);
    app.removeListener('before-quit', disposeWifi);
    disposeWifi();
    dock?.dispose();
    morningConnections.delete(win);
    snoozeGestures.delete(win);
    ipcMain.removeListener('baby:morning-painted', morningPainted);
    babyPlacement.delete(win); babyFrames.delete(win); babyAnchors.delete(win);
    ipcMain.removeListener('baby:reduced-motion', motionPreference);
    recordPetDiagnostic('pet_window_closed');
    clearTimeout(recoveryTimer);
    clearTimeout(healthyTimer);
    clearInterval(babyTimer); clearInterval(motionTimer);
    powerMonitor.removeListener('suspend', suspendSocial); powerMonitor.removeListener('lock-screen', lockSocial);
    powerMonitor.removeListener('resume', resumeSocial); powerMonitor.removeListener('unlock-screen', unlockSocial);
    ipcMain.removeHandler('baby:read');
    ipcMain.removeHandler('baby:feed');
    clearArm();
    brain.dispose();
    screen.removeListener('display-removed', recoverPosition);
    screen.removeListener('display-added', recoverPosition);
    screen.removeListener('display-metrics-changed', recoverPosition);
    ipcMain.removeHandler('egg:snapshot');
    ipcMain.removeListener('egg:hover', hover);
    ipcMain.removeListener('egg:drag-start', start);
    ipcMain.removeListener('egg:drag-move', move);
    ipcMain.removeHandler('egg:drag-end');
    ipcMain.removeHandler('pet:read-state');
    ipcMain.removeListener('egg:drag-cancel', cancel);
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  win.webContents.session.setPermissionCheckHandler(() => false);
  win.webContents.on('render-process-gone', (_event, details) => {
    // The main process still owns the pet and its storage. Reuse this window so
    // a renderer crash cannot trigger window-all-closed or create a second pet.
    recordPetDiagnostic(`pet_renderer_gone_${details.reason}`);
    console.error('펫 화면 프로세스 종료:', details.reason);
    clearTimeout(healthyTimer);
    if (!shouldRecover() || win.isDestroyed()) return;
    if (recoveryAttempts >= 2) {
      recordPetDiagnostic('pet_renderer_recovery_exhausted');
      return;
    }
    recoveryAttempts++;
    recovering = true;
    clearTimeout(recoveryTimer);
    recoveryTimer = setTimeout(() => {
      if (win.isDestroyed() || !shouldRecover()) return;
      recordPetDiagnostic('pet_renderer_reload_attempt');
      try { win.reload(); }
      catch { recordPetDiagnostic('pet_renderer_reload_failed'); }
    }, recoveryAttempts * 300);
  });
  win.webContents.on('did-fail-load', (_event, code, _description, _url, isMainFrame) => {
    if (isMainFrame && code !== -3) recordPetDiagnostic('pet_renderer_load_failed');
  });
  win.webContents.on('did-finish-load', () => {
    const size = stageSize(currentPet().stage);
    const bounds = win.getBounds();
    if (bounds.width !== size.width || bounds.height !== size.height) {
      const area = screen.getDisplayMatching(bounds).workArea;
      const point = clampPosition({ x: bounds.x + Math.round((bounds.width - size.width) / 2),
        y: bounds.y + Math.round((bounds.height - size.height) / 2) }, area, size);
      win.setBounds({ ...point, ...size }, false);
    }
    if (!recovering && recoveryAttempts < 2) return;
    recovering = false;
    recordPetDiagnostic('pet_renderer_recovered');
    // Two immediate repeated crashes are bounded; a later independent crash can recover.
    clearTimeout(healthyTimer);
    healthyTimer = setTimeout(() => { recoveryAttempts = 0; }, 30_000);
  });
  appearance?.attach(win, update => {
    const before = babyBodyInset(attentionLevel), anchor = visibleAnchor();
    const area = screen.getDisplayNearestPoint(anchor).workArea;
    update();
    const after = babyBodyInset(attentionLevel);
    const right = Math.abs(anchor.x + before.width - area.x - area.width) < 1;
    const left = Math.abs(anchor.x - area.x) < 1;
    const top = Math.abs(anchor.y - area.y) < 1;
    placeVisible({ x: left ? area.x : right ? area.x + area.width - after.width : anchor.x + (before.width-after.width)/2,
      y: top ? area.y : anchor.y + before.height-after.height }, area);
    if (lastBabyView) publishBaby(lastBabyView);
  });
  await win.loadFile(page);
  if (show) {
    if (pet.stage === 'baby') showPetWithEntrance(win);
    else win.showInactive();
  }
  return win;
}
