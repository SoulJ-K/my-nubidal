import { quietProposalMuted, type FollowupRecord, type MoveProposal } from '../shared/followup';

/**
 * The child's first light suggestion (2026-10-28 D-089 (3)): a one-time alarm or reminder put off twice gets
 * 「아예 다른 때로 옮길까요?」 on its own card. Pure rules: no clock, storage or window. Nothing moves until the user
 * presses a button (D-032), and nothing is shown before the pet is a child.
 */
const DAY_MS = 24 * 60 * 60 * 1000;
export const MOVE_PROPOSAL = Object.freeze({ afterNotYet: 2, perDay: 2, refusalsBeforeRest: 2, restMs: 4 * DAY_MS });
/** Child stage only. `since` is when proposals were (re)started; earlier refusals no longer count toward a rest. */
export interface ProposalSettings { on: boolean; since: number }

const pad = (n: number) => String(n).padStart(2, '0');
const day = (at: number) => { const d = new Date(at); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

/** Two refusals in a row (declined, or 아직이에요 again with the suggestion on screen) rest proposals for four days.
 * 했어요 and 취소할게요 leave a shown suggestion unanswered and do not count. */
export function proposalsResting(records: readonly FollowupRecord[], now: number, since: number): boolean {
  const answered = records.map(r => r.proposal).filter((p): p is MoveProposal => p?.answeredAt != null && p.answeredAt >= since)
    .sort((a, b) => a.answeredAt! - b.answeredAt!);
  const last = answered.slice(-MOVE_PROPOSAL.refusalsBeforeRest);
  return last.length === MOVE_PROPOSAL.refusalsBeforeRest && last.every(p => p.answer !== 'moved') &&
    now < last[last.length - 1].answeredAt! + MOVE_PROPOSAL.restMs;
}

/**
 * Whether this card shows the suggestion now. A suggestion already on screen stays until answered; a new one needs a
 * one-time item put off twice whose card is waiting, no earlier suggestion for it, fewer than two shown today, and no rest.
 * `oneTime` is the schedule's own fact (repeat occurrences have no single time to move).
 */
export function proposalOpen(record: FollowupRecord, records: readonly FollowupRecord[], now: number,
  settings: ProposalSettings | null, oneTime: boolean, morningShown = false): boolean {
  const existing = record.proposal;
  if (quietProposalMuted(record) || record.status !== 'active' || record.kind === 'timer' || !oneTime || record.rounds[record.round].answer !== null ||
      record.cardAt === null || record.cardAt > now) return false;
  if (existing) return existing.answer === null;
  if (!settings?.on || record.notYetCount < MOVE_PROPOSAL.afterNotYet) return false;
  return countMoveProposalsToday(records, now) + Number(morningShown) < MOVE_PROPOSAL.perDay && !proposalsResting(records, now, settings.since);
}

export function countMoveProposalsToday(records: readonly FollowupRecord[], now: number): number {
  const today = day(now);
  return records.filter(r => r.proposal && day(r.proposal.shownAt) === today).length;
}

/** Tomorrow (by the device calendar) at the item's own clock time. */
export function tomorrowAt(dueAt: number, now: number): number {
  const due = new Date(dueAt), today = new Date(now);
  return new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1, due.getHours(), due.getMinutes()).getTime();
}
/** The stored shape of a new instant, from the device clock. */
export function localInstant(at: number): { dueAt: number; localDateTime: string; utcOffsetMinutes: number } {
  const d = new Date(at);
  return { dueAt: at, localDateTime: `${day(at)} ${pad(d.getHours())}:${pad(d.getMinutes())}`, utcOffsetMinutes: -d.getTimezoneOffset() };
}
export function proposalLabel(at: number, now: number): string {
  const d = new Date(at), when = day(at) === day(now + DAY_MS) ? '내일' : day(at) === day(now) ? '오늘' : `${d.getMonth() + 1}월 ${d.getDate()}일`;
  return `${when} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 제안 그만 / 그만 제안해 / 제안하지 말아줘 → off, 제안 다시 해 줘 / 다시 제안해 / 제안 켜 → on; null for anything else
 * (a bare 「제안해 줘」 asks for a suggestion, not the switch). */
export function parseProposalToggle(input: unknown): boolean | null {
  if (typeof input !== 'string' || input.length > 40) return null;
  const text = input.trim().replace(/[\s.!?？。~]+/g, '').replace(/^먼저/, '').replace(/좀/g, '');
  const ending = '(?:해|해줘|해요|해주세요|할래|하자|줘|요|세요|돼|돼요)?';
  if (new RegExp(`^(?:제안(?:은|을|도|하는거)?(?:그만|하지마|하지말아|꺼|끄기|안해도돼|안해도돼요|필요없어)|그만제안)${ending}$`).test(text)) return false;
  if (new RegExp(`^(?:제안(?:을|도)?(?:다시|켜|켜기)|다시제안|제안다시켜|제안(?:을)?다시시작)${ending}$`).test(text)) return true;
  return null;
}
