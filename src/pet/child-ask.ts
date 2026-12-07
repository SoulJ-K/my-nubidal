/**
 * The child asks first (2026-10-28 D-089 (4)): a few times a day it comes to the user and asks to be clicked, to play,
 * or for the food that is out. Which one leans toward the care the user actually gave since the baby days; the total
 * never grows with care. Pure rules: no clock, storage or window. No numbers or "taste" are shown (D-024).
 */
export type AskKind = 'touch' | 'play' | 'food';
export const ASK_KINDS: readonly AskKind[] = Object.freeze(['touch', 'play', 'food']);
const MINUTE = 60_000, DAY = 24 * 60 * MINUTE;
export const CHILD_ASK = Object.freeze({
  perDay: 3, gapMs: 60 * MINUTE, passesToStop: 2, durationMs: 8000, afterChildMs: 30 * MINUTE,
  windowDays: 28, floor: 0.15,
  /** Chance per one-second check once everything allows it: on average about ten minutes after it may. */
  chancePerCheck: 1 / 600,
});
export interface AskRecord { atMs: number; kind: AskKind; outcome: 'answered' | 'passed' }

const pad = (n: number) => String(n).padStart(2, '0');
const localDay = (at: number) => { const d = new Date(at); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

/** Daily limits: three a day, an hour apart, and none after two asks in a row went by unanswered today. */
export function askAllowedToday(history: readonly AskRecord[], now: number): boolean {
  const today = history.filter(r => localDay(r.atMs) === localDay(now)).sort((a, b) => a.atMs - b.atMs);
  if (today.length >= CHILD_ASK.perDay) return false;
  if (history.some(r => r.atMs <= now && now - r.atMs < CHILD_ASK.gapMs)) return false;
  const last = today.slice(-CHILD_ASK.passesToStop);
  return !(last.length === CHILD_ASK.passesToStop && last.every(r => r.outcome === 'passed'));
}

/** Care times per kind of ask. `repeatedTouch` days drop that day's clicks (the child did not enjoy them). */
export interface AskEvidence { touch: number[]; touchSocial: number[]; repeatedTouch: number[]; play: number[]; food: number[] }
/**
 * Lean: each day in the last 28 on which the user gave that care counts, newer days more. The orb's own value adds a
 * small inborn lean (D-025), so two children cared for alike still differ a little.
 */
export function askWeights(evidence: AskEvidence, now: number, innate: AskKind): Record<AskKind, number> {
  const weight = (times: readonly number[], skip: ReadonlySet<string> = new Set()) => {
    const days = new Map<string, number>();
    for (const at of times) {
      const age = Math.floor((now - at) / DAY);
      if (at > now || age >= CHILD_ASK.windowDays || skip.has(localDay(at))) continue;
      days.set(localDay(at), Math.max(days.get(localDay(at)) ?? 0, 1 - age / CHILD_ASK.windowDays));
    }
    return [...days.values()].reduce((sum, w) => sum + w, 0);
  };
  const uncomfortable = new Set(evidence.repeatedTouch.map(localDay));
  // A day counts once even when both a click and praise happened.
  const touchTimes = [...evidence.touch.filter(at => !uncomfortable.has(localDay(at))), ...evidence.touchSocial];
  const base = (kind: AskKind) => 0.5 + (kind === innate ? 0.5 : 0);
  return { touch: base('touch') + weight(touchTimes), play: base('play') + weight(evidence.play), food: base('food') + weight(evidence.food) };
}
/** Probabilities over the kinds possible now; none falls under 15%, so the child never asks only one thing. */
export function askChances(weights: Record<AskKind, number>, available: readonly AskKind[]): Partial<Record<AskKind, number>> {
  if (!available.length) return {};
  const floor = Math.min(CHILD_ASK.floor, 1 / available.length);
  const total = available.reduce((sum, kind) => sum + weights[kind], 0);
  return Object.fromEntries(available.map(kind => [kind, floor + (1 - floor * available.length) * weights[kind] / total]));
}
export function chooseAsk(weights: Record<AskKind, number>, available: readonly AskKind[], random: number): AskKind | null {
  const chances = askChances(weights, available);
  let left = random;
  for (const kind of available) { left -= chances[kind]!; if (left < 0) return kind; }
  return available[available.length - 1] ?? null;
}
/** The inborn lean, from the orb id the baby hatched with (same idea as the urgency act preference). */
export function innateAsk(orbId: string): AskKind {
  // FNV-1a: spreads evenly over three kinds whatever the id looks like.
  let hash = 0x811c9dc5;
  for (const c of orbId) hash = Math.imul(hash ^ c.charCodeAt(0), 0x01000193) >>> 0;
  return ASK_KINDS[hash % ASK_KINDS.length];
}
