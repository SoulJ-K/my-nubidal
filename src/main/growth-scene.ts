import { ipcMain, powerMonitor, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { GROWTH_SCENES, adultOfferable, growthInvitable, growthOfferable, localDay, nextGrowthScene, type Growth, type GrowthScene } from '../pet/growth';
import type { GrowthRepository } from '../storage/growth-repository';
import type { PreparationService } from '../assistant/preparation';
import { taskDate } from '../shared/task';

/** Omens before the scene (D-089 (2)): a few a day, an hour apart, only while the user is at the screen. */
export const GROWTH_OMEN = Object.freeze({ perDay: 4, gapMs: 60 * 60 * 1000, chancePerCheck: 1 / 600, durationMs: 2400 });
export type GrowthCard = PetGrowthCard;
const PREPARATION_RETRY_MS = 60_000;
const PASSIVE_CARD_MS = 45_000;
const ACTIVE_IDLE_SECONDS = 120;
const isAdultCard = (card: GrowthCard | null) => card !== null && card !== 'invite' && card !== 'intro';
export interface GrowthSceneOptions {
  now?: () => number;
  random?: () => number;
  /** Seconds since the user's last input (default: the system's). */
  idleSeconds?: () => number;
  elapsed?: () => number;
  /** Cached by the existing growth checkpoint and writes. */
  automaticState?: () => Growth | null;
  preparation?: Pick<PreparationService, 'offer' | 'answer'>;
  focusAdultCards?: boolean;
  adultOffersAllowed?: () => boolean;
  /** Hiding the pet defers its growth presentation without answering the invitation. */
  presentationAllowed?: () => boolean;
  openChildGuide: () => void;
  aiNotice?: { pending(): boolean; displayed(): boolean };
  /** Growth state changed: the app re-reads it (stage, switch, menu). */
  changed: () => void;
}

/**
 * The witnessed growth from baby to child inside the existing pet window (D-089 (2), D-092 (5)).
 * The page plays each scene and asks to save it; a scene is saved only while the user can see the window, and the
 * next one plays only after that save. The child is made at `settled`. Nothing here starts on its own: the omen is a
 * gesture, and the scene opens from the invite card or the menu.
 */
export function createGrowthScene(win: BrowserWindow, growth: GrowthRepository, options: GrowthSceneOptions) {
  const page = path.join(__dirname, '../renderer/index.html');
  const now = () => options.now?.() ?? Date.now();
  const elapsed = () => options.elapsed?.() ?? performance.now();
  let playing = false;
  let card: GrowthCard | null = null;
  let passiveUntil: number | undefined;
  let focusedCard = false;
  let nextPreparationCheck = -Infinity;
  let offer: ReturnType<PreparationService['offer']> = null;
  let actionToken: number | undefined;
  let abilitySequence = 0;
  let abilityToken: number | undefined;
  let locked = Boolean(options.automaticState && powerMonitor.getSystemIdleState(ACTIVE_IDLE_SECONDS) === 'locked');
  let suspended = false, disposed = false;
  let omens: number[] = [];
  const read = () => growth.read();
  const send = (channel: string, value?: unknown) => { if (!disposed && !win.isDestroyed()) win.webContents.send(channel, value); };
  const available = () => options.presentationAllowed?.() !== false && !disposed && !win.isDestroyed() && win.isVisible() && !win.isMinimized() && !locked && !suspended;
  const pause = () => { if (playing) { playing = false; send('growth:pause'); options.changed(); } };
  const hide = () => {
    abilityToken = undefined;
    if (card && card !== 'invite' && card !== 'intro') showCard(null);
    pause();
  };
  const lock = () => { locked = true; hide(); };
  const unlock = () => { locked = false; refreshAIIntroduction(); };
  const suspend = () => { suspended = true; hide(); };
  const resume = () => { suspended = false; refreshAIIntroduction(); };
  powerMonitor.on('lock-screen', lock); powerMonitor.on('unlock-screen', unlock);
  powerMonitor.on('suspend', suspend); powerMonitor.on('resume', resume);
  win.on('hide', hide); win.on('minimize', hide);
  win.on('show', refreshAIIntroduction); win.on('restore', refreshAIIntroduction);
  const valid = (event: IpcMainInvokeEvent) => !disposed && !win.isDestroyed() && event.sender === win.webContents &&
    event.senderFrame === win.webContents.mainFrame && event.senderFrame?.url === pathToFileURL(page).href;
  const publishCard = () => {
    if (disposed || win.isDestroyed()) return;
    if (options.presentationAllowed?.() === false) {
      abilityToken = undefined; actionToken = undefined;
      win.webContents.send('growth:card', null);
      return;
    }
    abilityToken = card === 'intro' && available() && options.aiNotice?.pending() ? ++abilitySequence : undefined;
    actionToken = isAdultCard(card) ? ++abilitySequence : undefined;
    const details = offer && { taskTitle: offer.taskTitle, scheduleTitle: offer.scheduleTitle, from: offer.from, to: offer.to };
    win.webContents.send('growth:card', card, abilityToken ?? actionToken, details);
  };
  function refreshAIIntroduction(): void { if (card === 'intro') publishCard(); }
  function focusCard(focused: boolean): void {
    if (!options.focusAdultCards || win.isDestroyed() || focusedCard === focused) return;
    focusedCard = focused;
    win.setFocusable(focused);
    if (focused) win.focus();
  }
  function showCard(next: GrowthCard | null, automatic = false): void {
    if (next !== 'preparation') offer = null;
    passiveUntil = automatic ? elapsed() + PASSIVE_CARD_MS : undefined;
    focusCard(!automatic && isAdultCard(next));
    card = next;
    publishCard();
    options.changed();
  }
  // A reloaded page receives a new token for the current card, invalidating any previous display report.
  const reloaded = () => { if (playing) { playing = false; options.changed(); } publishCard(); };
  const loading = () => {
    if (passiveUntil !== undefined) showCard(null);
    abilityToken = undefined; actionToken = undefined;
  };
  win.webContents.on('did-start-loading', loading);
  win.webContents.on('did-finish-load', reloaded);
  const view = () => ({ playing, card, next: (() => { try { const s = read(); return s ? nextGrowthScene(s) : null; } catch { return null; } })() });
  ipcMain.handle('growth:read', (event, ...args: unknown[]) => {
    if (!valid(event) || args.length) throw new Error('GROWTH_REQUEST_DENIED');
    return view();
  });
  ipcMain.handle('growth:witness', (event, ...args: unknown[]) => {
    if (!valid(event) || args.length !== 1 || !GROWTH_SCENES.includes(args[0] as GrowthScene) || args[0] === 'introduced') throw new Error('GROWTH_REQUEST_DENIED');
    // Unseen scenes are never saved: hidden, locked or asleep pauses the scene where it was.
    if (!playing || !available()) throw new Error('GROWTH_PAUSED');
    growth.witness(args[0] as GrowthScene);
    if (args[0] === 'settled') options.changed();
    if (args[0] === 'met') {
      playing = false;
      showCard('intro');
    }
    return view();
  });
  ipcMain.handle('growth:intro-viewed', (event, ...args: unknown[]) => {
    if (!valid(event) || args.length !== 1 || !Number.isSafeInteger(args[0])) return false;
    if (!available() || card !== 'intro' || args[0] !== abilityToken || !options.aiNotice?.pending()) return false;
    abilityToken = undefined;
    return options.aiNotice.displayed();
  });
  ipcMain.handle('growth:answer', (event, ...args: unknown[]) => {
    if (!valid(event) || args.length < 1 || args.length > 2 || typeof args[0] !== 'boolean' ||
        (args.length === 2 && !Number.isSafeInteger(args[1]))) throw new Error('GROWTH_REQUEST_DENIED');
    if (actionToken !== undefined || args.length === 2) {
      if (!available() || args.length !== 2 || actionToken === undefined || args[1] !== actionToken) return view();
      if ((card === 'adult-invite' || card === 'adult-confirm') && args[0]) {
        growth.becomeAdult();
        showCard('adult-grown');
      } else if (card === 'preparation' && offer) {
        const reply = options.preparation?.answer(offer, args[0]);
        showCard(null);
        return { ...view(), message: reply?.message };
      } else showCard(null);
      return view();
    }
    if (card === 'invite') { showCard(null); if (args[0]) open(); }
    else if (card === 'intro') {
      if (!available()) return view();
      const state = read();
      if (state?.scene === 'met') growth.witness('introduced');
      else if ((!state || state.stage === 'baby' || nextGrowthScene(state) !== null)) return view();
      showCard(null);
      if (args[0]) options.openChildGuide();
    }
    return view();
  });
  /** Menu or invite: starts (or resumes) the scene when the user can see it. */
  function open(): boolean {
    const state = read();
    if (playing || !state || !available() || (card !== null && card !== 'invite' && card !== 'intro')) return false;
    if (adultOfferable(state, now())) {
      if (state.adultInvitedAtMs === undefined && !growth.inviteAdult()) return false;
      showCard('adult-confirm');
      return true;
    }
    if (!growthOfferable(state, now())) return false;
    if (state.scene === 'met') { showCard('intro'); return true; }
    if (card === 'invite') card = null;
    playing = true;
    send('growth:play', nextGrowthScene(state));
    options.changed();
    return true;
  }
  function offerAdult(state: Growth, at: number, automatic: boolean): boolean {
    if (state.stage === 'child' && state.adultInvitedAtMs === undefined && adultOfferable(state, at) && growth.inviteAdult()) {
      showCard('adult-invite', automatic);
      return true;
    }
    if (state.stage !== 'adult' || state.proposals?.on === false || !options.preparation) return false;
    const day = taskDate(at);
    const alreadyOffered = (state.preparationOfferedOn ?? '') >= day;
    if (automatic) {
      const observed = elapsed();
      if (alreadyOffered || observed < nextPreparationCheck) return false;
      nextPreparationCheck = observed + PREPARATION_RETRY_MS;
    }
    const candidate = options.preparation.offer();
    if (!candidate || candidate.to !== day) return false;
    // A manual card also counts as having been offered today. Explicit clicks still let the user
    // reach another candidate, even on the same day.
    if (!alreadyOffered && !growth.reservePreparationOffer(day) && automatic) return false;
    offer = candidate;
    showCard('preparation', automatic);
    return true;
  }
  return {
    open, refreshAIIntroduction,
    refreshVisibility() {
      if (options.presentationAllowed?.() === false) { pause(); focusCard(false); }
      else focusCard(isAdultCard(card) && passiveUntil === undefined);
      publishCard();
    },
    playing: () => playing,
    /** Asks, urgency acts and solo play wait while the scene or its card is up. */
    busy: () => options.presentationAllowed?.() !== false && (playing || card !== null),
    /** 「성장 함께 보기」 before the first scene, 「성장 이어보기」 once it has begun; null when nothing is offered. */
    menuLabel(): string | null {
      try {
        const state = read();
        if (!state || state.stage === 'adult') return null;
        // Seeing or deferring the invitation has not started an adult growth scene.
        if (adultOfferable(state, now())) return '성체 성장 함께 보기';
        if (!growthOfferable(state, now())) return null;
        return state.scene === undefined ? '성장 함께 보기' : '성장 이어보기';
      } catch { return null; }
    },
    /** A click on the baby: during the scene it is swallowed; from the day after readiness it may show today's invite. */
    click(calm: boolean): boolean {
      if (options.presentationAllowed?.() === false) return false;
      if (playing || (card !== null && card !== 'invite')) {
        if (passiveUntil !== undefined && available() && options.adultOffersAllowed?.() !== false) {
          passiveUntil = undefined;
          focusCard(true);
        }
        return true;
      }
      if (!calm || card !== null) return false;
      try {
        const state = read();
        if (state && available() && options.adultOffersAllowed?.() !== false && offerAdult(state, now(), false)) return true;
        if (state && state.stage !== 'baby' && nextGrowthScene(state) === null && available() && options.aiNotice?.pending()) {
          showCard('intro');
          return true;
        }
        if (!state || !growthInvitable(state, now()) || !growth.invite()) return false;
      } catch { return false; }
      showCard('invite');
      return true;
    },
    /** Reuses the life tick. Eligibility is cached and preparation lookups are limited to one per minute. */
    tick(calm: boolean, use?: { calm: boolean; idleSeconds: number }): void {
      if ((card === 'preparation' && (offer?.to !== taskDate(now()) ||
            options.automaticState?.()?.proposals?.on === false)) ||
          (passiveUntil !== undefined && (elapsed() >= passiveUntil || options.adultOffersAllowed?.() === false ||
            (use && use.idleSeconds >= ACTIVE_IDLE_SECONDS)))) {
        showCard(null);
        return;
      }
      if (!playing && card === null && use?.calm && use.idleSeconds < ACTIVE_IDLE_SECONDS && available() &&
          options.adultOffersAllowed?.() !== false) {
        const state = options.automaticState?.();
        if (state && state.stage !== 'baby') {
          try { offerAdult(state, now(), true); } catch { /* Display only after a successful reservation. */ }
          return;
        }
      }
      // The random gate first, so the idle time and the store are read only about once in ten minutes.
      if (playing || card !== null || !calm || (options.random?.() ?? Math.random()) >= GROWTH_OMEN.chancePerCheck) return;
      if (!available() || (options.idleSeconds?.() ?? powerMonitor.getSystemIdleTime()) >= 120) return;
      const at = now();
      try {
        const state = read();
        if (!state || state.readyAtMs === null || state.stage !== 'baby' || state.scene !== undefined) return;
      } catch { return; }
      omens = omens.filter(t => localDay(t) === localDay(at));
      if (omens.length >= GROWTH_OMEN.perDay || omens.some(t => at - t < GROWTH_OMEN.gapMs)) return;
      omens.push(at);
      send('growth:omen');
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      powerMonitor.removeListener('lock-screen', lock); powerMonitor.removeListener('unlock-screen', unlock);
      powerMonitor.removeListener('suspend', suspend); powerMonitor.removeListener('resume', resume);
      for (const channel of ['growth:read', 'growth:witness', 'growth:answer', 'growth:intro-viewed']) ipcMain.removeHandler(channel);
      if (!win.isDestroyed()) {
        win.removeListener('hide', hide); win.removeListener('minimize', hide);
        win.removeListener('show', refreshAIIntroduction); win.removeListener('restore', refreshAIIntroduction);
        win.webContents.removeListener('did-start-loading', loading);
        win.webContents.removeListener('did-finish-load', reloaded);
      }
    },
  };
}
export type GrowthSceneController = ReturnType<typeof createGrowthScene>;
