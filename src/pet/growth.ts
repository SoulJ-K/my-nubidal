import { validTaskDate } from '../shared/task.ts';
import type { MorningHistory } from './morning-guidance';
import { validQueryPhrases, type QueryPhrase } from '../shared/query-phrase.ts';

/** Growth after hatching (2026-10-28 D-089). No clock, renderer or storage dependency.
 * Time alone always makes a baby ready; days the user spent with it shorten the wait a little.
 * Readiness never changes the stage: only a witnessed scene does (D-027). */
export type GrowthStage = 'baby' | 'child' | 'adult';
export interface EveningSlot {
  readonly day: string;
  readonly hour: 19 | 20 | 21 | 22;
}
/** Local date and hour high-water mark for clock changes and delivery recovery. */
export function afterEveningSlot(slot: EveningSlot, previous: EveningSlot | undefined): boolean {
  return !previous || slot.day > previous.day || (slot.day === previous.day && slot.hour > previous.hour);
}

export interface Growth {
  readonly stage: GrowthStage;
  /** When readiness was first detected. Never cleared. */
  readonly readyAtMs: number | null;
  readonly childSinceMs: number | null;
  readonly revision: number;
  readonly adultInvitedAtMs?: number;
  readonly adultSinceMs?: number;
  readonly preparationOfferedOn?: string;
  /** The child's 「먼저 제안하기」 switch (D-089), set only when the user changes it; absent means on since childSinceMs. */
  readonly proposals?: { readonly on: boolean; readonly since: number };
  readonly morningGuidance?: MorningHistory;
  readonly eveningChecklistSlot?: EveningSlot;
  /** Durable before delivery, so a renderer reload or restart cannot replay an uncertain offer. */
  readonly eveningChecklistPending?: EveningSlot;
  readonly queryPhrases?: readonly QueryPhrase[];
  /** Last growth scene the user watched to its end (D-089 (2)); absent until the scene starts. */
  readonly scene?: GrowthScene;
  /** Device-local day the invite card was last shown (once a day). */
  readonly invitedOn?: string;
}
/** The witnessed growth scene in order. `settled` is the moment it becomes a child (D-092: the tuft sprouts). */
export const GROWTH_SCENES = Object.freeze(['curl', 'glow', 'settled', 'met', 'introduced'] as const);
export type GrowthScene = typeof GROWTH_SCENES[number];
export interface ChildReadinessPolicy {
  readonly baseMs: number;
  /** Per local day with at least one user-initiated care or interaction. */
  readonly reductionPerDayMs: number;
  readonly maxReductionMs: number;
}

export const ADULT_GROWTH_MS = 14 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
/** User-selected: 21 days, one day off per day spent together, at most 7 (at least 14 days). */
export const DEFAULT_CHILD_READINESS_POLICY: ChildReadinessPolicy = Object.freeze({
  baseMs: 21 * DAY_MS, reductionPerDayMs: DAY_MS, maxReductionMs: 7 * DAY_MS,
});
/** Experience kinds the user started. Automatic sleep, finished meals and orb play (solo play
 * is stored under the same kind as a requested one) are not days spent together. */
export const CARE_DAY_KINDS = Object.freeze({
  life: Object.freeze(['food_offered', 'touch', 'sleep_touch'] as const),
  social: Object.freeze(['praise', 'reunion', 'cursor_play', 'repeated_touch'] as const),
});

const nonnegative = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
const pad = (n: number) => String(n).padStart(2, '0');
/** Device-local calendar day, so a burst of care on one day counts once. */
export function localDay(atMs: number): string {
  const date = new Date(atMs);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
export function careDayCount(times: Iterable<number>): number {
  const days = new Set<string>();
  for (const at of times) {
    if (!nonnegative(at)) throw new Error('INVALID_GROWTH_EVIDENCE');
    days.add(localDay(at));
  }
  return days.size;
}
export function validateChildPolicy(policy: ChildReadinessPolicy): void {
  if (!nonnegative(policy?.baseMs) || policy.baseMs === 0 || !nonnegative(policy.reductionPerDayMs) ||
      !nonnegative(policy.maxReductionMs) || policy.maxReductionMs >= policy.baseMs) throw new Error('INVALID_GROWTH_POLICY');
}
/** elapsedMs is baby time since naming, including time the app was closed. */
export function childReadiness(elapsedMs: number, careDays: number, policy: ChildReadinessPolicy = DEFAULT_CHILD_READINESS_POLICY) {
  validateChildPolicy(policy);
  if (!nonnegative(elapsedMs) || !nonnegative(careDays)) throw new Error('INVALID_GROWTH_EVIDENCE');
  // Divide instead of multiplying so a large day count cannot overflow.
  const reductionMs = policy.reductionPerDayMs === 0 || careDays < policy.maxReductionMs / policy.reductionPerDayMs
    ? careDays * policy.reductionPerDayMs : policy.maxReductionMs;
  const requiredMs = policy.baseMs - reductionMs;
  return { ready: elapsedMs >= requiredMs, reductionMs, requiredMs };
}

export function initialGrowth(): Growth {
  return { stage: 'baby', readyAtMs: null, childSinceMs: null, revision: 0 };
}
function validMorningHistory(history: MorningHistory): boolean {
  return !!history && /^\d{4}-\d{2}-\d{2}$/.test(history.shownOn) &&
    [0, 1, 2].includes(history.passes) &&
    (history.passes === 2 ? nonnegative(history.restUntil) : history.restUntil === null);
}
function validEveningSlot(slot: EveningSlot): boolean {
  if (!slot || typeof slot.day !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(slot.day) ||
      ![19, 20, 21, 22].includes(slot.hour)) return false;
  const day = new Date(`${slot.day}T00:00:00.000Z`);
  return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === slot.day;
}
/** Persisted values must be a reachable state. */
export function validateGrowth(state: Growth): void {
  if (!state || typeof state !== 'object' || !['baby', 'child', 'adult'].includes(state.stage) || !nonnegative(state.revision) ||
      (state.readyAtMs !== null && !nonnegative(state.readyAtMs)) ||
      (state.stage === 'baby' ? state.childSinceMs !== null :
        state.readyAtMs === null || !nonnegative(state.childSinceMs) || state.childSinceMs < state.readyAtMs) ||
      state.revision < (state.readyAtMs !== null ? 1 : 0) + (state.stage === 'baby' ? 0 : 1) +
        (state.adultInvitedAtMs === undefined ? 0 : 1) + (state.stage === 'adult' ? 1 : 0) ||
      (state.proposals !== undefined && (state.stage === 'baby' || !state.proposals || typeof state.proposals.on !== 'boolean' ||
        !nonnegative(state.proposals.since) || state.proposals.since < state.childSinceMs!)) ||
      (state.morningGuidance !== undefined && (state.stage === 'baby' || !validMorningHistory(state.morningGuidance))) ||
      (state.queryPhrases !== undefined && (state.stage === 'baby' || !validQueryPhrases(state.queryPhrases))) ||
      (state.eveningChecklistSlot !== undefined && (state.stage === 'baby' || !validEveningSlot(state.eveningChecklistSlot))) ||
      (state.eveningChecklistPending !== undefined && (state.stage === 'baby' || !validEveningSlot(state.eveningChecklistPending) ||
        !afterEveningSlot(state.eveningChecklistPending, state.eveningChecklistSlot))) ||
      (state.scene !== undefined && (!GROWTH_SCENES.includes(state.scene) || state.readyAtMs === null ||
        (GROWTH_SCENES.indexOf(state.scene) >= GROWTH_SCENES.indexOf('settled')) !== (state.stage !== 'baby'))) ||
      (state.adultInvitedAtMs !== undefined && (state.childSinceMs === null || !nonnegative(state.adultInvitedAtMs) ||
        state.adultInvitedAtMs - state.childSinceMs < ADULT_GROWTH_MS)) ||
      (state.stage === 'adult' ? !nonnegative(state.adultSinceMs) || state.childSinceMs === null ||
        state.adultSinceMs - state.childSinceMs < ADULT_GROWTH_MS || state.adultSinceMs < (state.adultInvitedAtMs ?? 0) :
        state.adultSinceMs !== undefined) ||
      (state.preparationOfferedOn !== undefined && (state.stage !== 'adult' || !validTaskDate(state.preparationOfferedOn))) ||
      (state.invitedOn !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(state.invitedOn))) {
    throw new Error('INVALID_GROWTH');
  }
}
/** Keep v7 readable by existing backup tools. The timestamp carries the adult stage. */
export function readStoredGrowth(stored: Growth): Growth {
  const state: Growth = stored?.stage === 'child' && stored.adultSinceMs !== undefined
    ? { ...stored, stage: 'adult' } : stored;
  validateGrowth(state);
  return state;
}
export function growthDocument(state: Growth): string {
  validateGrowth(state);
  return JSON.stringify(state.stage === 'adult' ? { ...state, stage: 'child' } : state);
}
/** Turn the child's suggestions off or back on; turning on starts a fresh count for move proposals. */
export function setProposals(state: Growth, on: boolean, now: number): Growth {
  if (state.stage === 'baby') throw new Error('GROWTH_NOT_CHILD');
  if (!nonnegative(now)) throw new Error('INVALID_GROWTH_EVIDENCE');
  return { ...state, proposals: { on, since: Math.max(now, state.childSinceMs!) }, revision: state.revision + 1 };
}
export function markChildReady(state: Growth, now: number): Growth {
  if (!nonnegative(now)) throw new Error('INVALID_GROWTH_EVIDENCE');
  if (state.readyAtMs !== null) return state;
  return { ...state, readyAtMs: now, revision: state.revision + 1 };
}
/** Only the scene the user watches calls this. */
export function becomeChild(state: Growth, now: number): Growth {
  if (state.stage !== 'baby') return state;
  if (state.readyAtMs === null) throw new Error('GROWTH_NOT_READY');
  if (!nonnegative(now)) throw new Error('INVALID_GROWTH_EVIDENCE');
  return { ...state, stage: 'child', childSinceMs: Math.max(now, state.readyAtMs), revision: state.revision + 1 };
}

/** The next scene to watch: null before readiness, after the end, or for a child grown without the scene (tests). */
export function nextGrowthScene(state: Growth): GrowthScene | null {
  if (state.readyAtMs === null) return null;
  if (state.scene === undefined) return state.stage === 'baby' ? 'curl' : null;
  return GROWTH_SCENES[GROWTH_SCENES.indexOf(state.scene) + 1] ?? null;
}
/** Saves one watched scene, strictly in order; `settled` also makes the child in the same step. */
export function witnessGrowth(state: Growth, scene: GrowthScene, now: number): Growth {
  if (nextGrowthScene(state) !== scene) throw new Error('GROWTH_SCENE_ORDER');
  const grown = scene === 'settled' ? becomeChild(state, now) : state;
  return { ...grown, scene, revision: grown.revision + (grown === state ? 1 : 0) };
}
/** From the day after readiness (device calendar) the scene may be offered; the ready day shows only the omen. */
export function growthOfferable(state: Growth, now: number): boolean {
  return nextGrowthScene(state) !== null && state.readyAtMs !== null && localDay(now) > localDay(state.readyAtMs);
}
/** The click invite: once a day, before the scene has started. */
export function growthInvitable(state: Growth, now: number): boolean {
  return growthOfferable(state, now) && state.scene === undefined && state.invitedOn !== localDay(now);
}
export function markInvited(state: Growth, now: number): Growth {
  return { ...state, invitedOn: localDay(now), revision: state.revision + 1 };
}

/** Wall time since the same pet was saved as a child, including time with the app closed. */
export function adultOfferable(state: Growth, now: number): boolean {
  return state.stage === 'child' && state.childSinceMs !== null && nonnegative(now) &&
    (state.adultInvitedAtMs !== undefined || now - state.childSinceMs >= ADULT_GROWTH_MS);
}
export function inviteAdult(state: Growth, now: number): Growth {
  if (state.adultInvitedAtMs !== undefined || !adultOfferable(state, now)) return state;
  return { ...state, adultInvitedAtMs: now, revision: state.revision + 1 };
}
export function becomeAdult(state: Growth, now: number): Growth {
  if (state.stage === 'adult') return state;
  if (!nonnegative(now) || !adultOfferable(state, now)) throw new Error('GROWTH_NOT_READY');
  return { ...state, stage: 'adult', adultSinceMs: Math.max(now, state.adultInvitedAtMs ?? 0), revision: state.revision + 1 };
}
