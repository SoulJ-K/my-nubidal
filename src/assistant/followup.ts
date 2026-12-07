import { followupKey, quietProposalMuted, type AttentionState, type FollowupKey, type FollowupNotice, type FollowupRecord,
  type FollowupSubject, type UpcomingSchedule } from '../shared/followup';
import type { SystemDelivery } from '../shared/timer';
import { FollowupRepository } from '../storage/followup-repository';

const CARD_WAIT_MS = 120000;
/** Schedules are processed every 500ms, so only a closed app or a sleeping Mac makes a round this late. */
export const MISSED_AFTER_MS = 60000;

/** Use the due batch once. Recovered or long-missed rounds retain their result card and system notification. */
export function freshSnoozeDue(notices: readonly FollowupNotice[], now: number): boolean {
  return notices.some(notice => notice.reason === 'reminder' &&
    notice.dueAt <= now && now - notice.dueAt <= MISSED_AFTER_MS);
}

/** Result state is independent of initial notification receipt and original schedule. */
export class FollowupService {
  private preferred?: string;
  private recovered = new Set<string>();
  private disposed = false;
  constructor(private store: FollowupRepository, private now: () => number, private changed: () => void = () => {},
    private snoozed: (key: FollowupKey, count: number) => void = () => {}) {
    for (const row of store.all()) {
      if (row.status === 'active' && row.nextReminderAt !== null && row.nextReminderAt <= now()) this.recovered.add(followupKey(row));
      // Stored records are shared read-only copies; save a changed copy.
      if (row.rounds.some(round => round.delivery === 'requested'))
        store.save({ ...row, rounds: row.rounds.map(round => round.delivery === 'requested' ? { ...round, delivery: 'unknown' } : round) });
    }
  }
  records(): FollowupRecord[] { return this.store.all(); }
  revision(): string { return this.store.revision(); }
  register(subject: FollowupSubject, options: {legacyAcknowledged?: boolean; processedAt?: number} = {}): FollowupRecord {
    const existing = this.store.get(subject);
    if (existing) return existing;
    const now = Math.trunc(options.processedAt ?? this.now());
    const legacy = options.legacyAcknowledged === true;
    // A missed round has already waited past its time, so its card opens at once (D-088).
    const cardAt = legacy ? null : now - subject.dueAt > MISSED_AFTER_MS ? now : now + CARD_WAIT_MS;
    const row: FollowupRecord = { ...subject, title: subject.title.trim() || (subject.kind === 'timer' ? '타이머' : subject.kind === 'alarm' ? '알람' : '리마인더'),
      firstProcessedAt: now, acknowledgedAt: null, status: legacy ? 'legacy' : 'active',
      round: 0, rounds: [{number:0,dueAt:subject.dueAt,processedAt:now,acknowledgedAt:null,delivery:'not-requested',answer:null}],
      nextReminderAt:null, cardAt, notYetCount:0, completedAt:null, undo:null };
    this.store.save(row); this.changed(); return row;
  }
  private active(key: FollowupKey, round?: number): FollowupRecord | undefined {
    if (this.disposed) return;
    const row = this.store.get(key);
    return row?.status === 'active' && (round === undefined || row.round === round) ? row : undefined;
  }
  awaitingResult(key: FollowupKey): boolean { return this.active(key) !== undefined; }
  acknowledge(key: FollowupKey, round?: number, openCard = true): boolean {
    const row = this.active(key, round); if (!row) return false;
    const now = Math.trunc(this.now());
    row.acknowledgedAt ??= now; row.rounds[row.round].acknowledgedAt ??= now;
    if (openCard) row.cardAt = now;
    else if (row.round === 0 && row.notYetCount === 0) row.cardAt = null;
    this.store.save(row);
    if (openCard) this.preferred = followupKey(key);
    this.changed(); return true;
  }
  openCard(key: FollowupKey, round?: number): boolean {
    const row = this.active(key, round); if (!row) return false;
    row.cardAt = Math.trunc(this.now()); this.store.save(row);
    this.preferred = followupKey(key); this.changed(); return true;
  }
  done(key: FollowupKey, round: number): boolean {
    const row = this.active(key, round); if (!row) return false;
    const now = Math.trunc(this.now());
    row.undo = { expiresAt: now + 5000, nextReminderAt: row.nextReminderAt, cardAt: row.cardAt, answer: row.rounds[row.round].answer };
    row.status = 'done'; row.completedAt = now; row.nextReminderAt = null; row.cardAt = null;
    row.rounds[row.round].answer = 'done';
    this.store.save(row); this.clearPreferred(key); this.changed(); return true;
  }
  undo(key: FollowupKey): boolean {
    const row = this.store.get(key), now = Math.trunc(this.now());
    if (this.disposed || row?.status !== 'done' || !row.undo || now >= row.undo.expiresAt || now < row.completedAt!) return false;
    const undo = row.undo;
    row.status = 'active'; row.completedAt = null; row.cardAt = undo.cardAt;
    row.nextReminderAt = undo.nextReminderAt; row.rounds[row.round].answer = undo.answer; row.undo = null;
    this.store.save(row); this.changed(); return true;
  }
  notYet(key: FollowupKey, round: number, delayMs: number, proposalVisible = (_row: FollowupRecord) => true): boolean {
    const row = this.active(key, round), now = Math.trunc(this.now());
    if (!row || row.rounds[round].answer !== null || !Number.isSafeInteger(delayMs) || delayMs <= 0 || !Number.isSafeInteger(now + delayMs)) return false;
    row.rounds[round].answer = 'not-yet'; row.notYetCount++;
    // 아직이에요 again with the child's suggestion on screen is a refusal of the suggestion too (D-089).
    if (row.proposal?.answer === null && !quietProposalMuted(row) && proposalVisible(row))
      row.proposal = { ...row.proposal, answer: 'passed', answeredAt: now };
    row.nextReminderAt = now + delayMs; row.cardAt = null; row.undo = null;
    this.store.save(row); this.clearPreferred(key); this.changed();
    this.snoozed(key, row.notYetCount);
    return true;
  }
  cancel(key: FollowupKey): boolean {
    const row = this.store.get(key);
    if (this.disposed || !row || row.status === 'cancelled' || row.status === 'legacy') return false;
    row.status = 'cancelled'; row.nextReminderAt = null; row.cardAt = null; row.undo = null; row.completedAt = null;
    this.store.save(row); this.clearPreferred(key); this.changed(); return true;
  }
  /** The child's suggestion is on this card (D-089): recorded once, when first shown. */
  showProposal(key: FollowupKey): boolean {
    const row = this.active(key);
    if (!row || row.proposal || quietProposalMuted(row)) return false;
    delete row.quietThroughRound; // An older round was muted, but this suggestion is new.
    row.proposal = { shownAt: Math.trunc(this.now()), answer: null, answeredAt: null };
    this.store.save(row); this.changed(); return true;
  }
  declineProposal(key: FollowupKey): boolean {
    const row = this.active(key);
    if (!row?.proposal || row.proposal.answer !== null || quietProposalMuted(row)) return false;
    row.proposal = { ...row.proposal, answer: 'declined', answeredAt: Math.trunc(this.now()) };
    this.store.save(row); this.changed(); return true;
  }
  /** Moved to a new time on the suggestion: reminders, urgency and life holds end as on a cancel, and the record says it moved — not done. */
  movedOut(key: FollowupKey): boolean {
    const row = this.active(key);
    if (!row?.proposal || row.proposal.answer !== null || quietProposalMuted(row)) return false;
    row.status = 'cancelled'; row.nextReminderAt = null; row.cardAt = null; row.undo = null;
    row.proposal = { ...row.proposal, answer: 'moved', answeredAt: Math.trunc(this.now()) };
    this.store.save(row); this.clearPreferred(key); this.changed(); return true;
  }
  delivery(key: FollowupKey, round: number, state: SystemDelivery): boolean {
    if (this.disposed) return false;
    const row = this.store.get(key);
    if (!row || !Number.isInteger(round) || round < 0 || round > row.round) return false;
    row.rounds[round].delivery = state; this.store.save(row); this.changed(); return true;
  }
  tick(suppressCue = (_dueAt: number) => false): FollowupNotice[] {
    if (this.disposed) return [];
    const notices: FollowupNotice[] = [], now = Math.trunc(this.now());
    const dueRows = this.records().filter(row => row.status === 'active' && row.nextReminderAt !== null && row.nextReminderAt <= now)
      .map(row => structuredClone(row));
    if (!dueRows.length) return notices;
    this.store.transaction(() => {
      for (const row of dueRows) {
        const due = row.nextReminderAt!;
        row.round++;
        const quietCue = suppressCue(due) || (row.quietThroughRound ?? -1) >= row.round;
        if (quietCue) row.quietThroughRound = row.round;
        row.rounds.push({number:row.round,dueAt:due,processedAt:now,acknowledgedAt:null,delivery:'requested',answer:null});
        row.nextReminderAt = null; row.cardAt = now;
        this.store.save(row);
        notices.push({kind:row.kind,id:row.id,title:row.title,dueAt:due,round:row.round,
          reason:this.recovered.has(followupKey(row)) ? 'recovered' : 'reminder', ...(quietCue ? { quietCue: true } : {})});
      }
    });
    for (const notice of notices) this.recovered.delete(followupKey(notice));
    if (notices.length) this.changed();
    return notices;
  }
  card(preferredKey?: FollowupKey, include = (_row: FollowupRecord) => true): { item: FollowupRecord; remainingCount: number } | null {
    const now = this.now();
    const active = this.records().filter(r => r.status === 'active');
    const rows = active.filter(r => include(r) && r.cardAt !== null && r.cardAt <= now)
      .sort((a,b) => a.firstProcessedAt - b.firstProcessedAt || followupKey(a).localeCompare(followupKey(b)));
    if (!rows.length) return null;
    const preferred = preferredKey ? followupKey(preferredKey) : this.preferred;
    return {item: rows.find(r => followupKey(r) === preferred) ?? rows[0], remainingCount: active.length - 1};
  }
  attention(upcoming: readonly UpcomingSchedule[] = [], child = false): AttentionState {
    const count = child ? 0 : this.records().reduce((max, row) =>
      row.status === 'active' ? Math.max(max, row.notYetCount) : max, 0);
    const level = count === 0 ? 0 : count === 1 ? 1 : 2;
    const imminent = upcoming.some(r => {
      const remaining = r.remainingMs ?? r.dueAt - this.now();
      return r.status === 'pending' && remaining >= 0 && remaining <= 180000;
    });
    return {holdLife: count > 0 || imminent, level, intervalSeconds: level === 2 ? Math.max(15,60 - (count - 2) * 15) : 60};
  }
  private clearPreferred(key: FollowupKey): void { if (this.preferred === followupKey(key)) this.preferred = undefined; }
  dispose(): void { if (this.disposed) return; this.disposed = true; this.store.close(); }
}
