import type { SystemDelivery } from './timer';
export interface FollowupKey { kind: 'timer' | 'alarm' | 'reminder'; id: string }
export interface FollowupSubject extends FollowupKey { title: string; dueAt: number }
export interface FollowupRound {
  number: number;
  dueAt: number;
  processedAt: number;
  acknowledgedAt: number | null;
  delivery: SystemDelivery;
  answer: 'not-yet' | 'done' | null;
}
export interface FollowupUndo {
  expiresAt: number;
  nextReminderAt: number | null;
  cardAt: number | null;
  answer: FollowupRound['answer'];
}
/** The child's 「아예 다른 때로 옮길까요?」 suggestion on this item's card (D-089). Older records have none. */
export type ProposalAnswer = 'moved' | 'declined' | 'passed';
export interface MoveProposal { shownAt: number; answer: ProposalAnswer | null; answeredAt: number | null }
export interface FollowupRecord extends FollowupSubject {
  firstProcessedAt: number;
  acknowledgedAt: number | null;
  status: 'active' | 'done' | 'cancelled' | 'legacy';
  round: number;
  rounds: FollowupRound[];
  nextReminderAt: number | null;
  cardAt: number | null;
  notYetCount: number;
  completedAt: number | null;
  undo: FollowupUndo | null;
  proposal?: MoveProposal;
  /** Quiet mode dropped the suggestion through this round. May include the next reserved round. */
  quietThroughRound?: number;
}
export interface FollowupNotice extends FollowupSubject { round: number; reason: 'reminder' | 'recovered'; quietCue?: true }
export interface UpcomingSchedule extends FollowupKey {
  dueAt: number;
  status: string;
  /** A running timer supplies monotonic remaining time; wall time is for date schedules. */
  remainingMs?: number;
}
export interface AttentionState { holdLife: boolean; level: 0 | 1 | 2; intervalSeconds: number }
export const followupKey = (key: FollowupKey): string => `${key.kind}:${key.id}`;
export function quietProposalMuted(row: FollowupRecord): boolean {
  return row.quietThroughRound !== undefined && (row.round <= row.quietThroughRound || row.proposal !== undefined);
}
export function validProposal(value: unknown, status: FollowupRecord['status']): value is MoveProposal {
  if (!value || typeof value !== 'object') return false;
  const p = value as MoveProposal;
  return Number.isSafeInteger(p.shownAt) && p.shownAt >= 0 &&
    (p.answer === null ? p.answeredAt === null :
      ['moved', 'declined', 'passed'].includes(p.answer) && Number.isSafeInteger(p.answeredAt) && p.answeredAt! >= p.shownAt) &&
    (p.answer !== 'moved' || status === 'cancelled');
}
