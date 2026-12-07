import { DatabaseSync } from 'node:sqlite';
import { validateBabyLife, type BabyLife } from '../pet/baby-life';
import { afterEveningSlot, becomeAdult, inviteAdult, becomeChild, setProposals, witnessGrowth, markInvited, growthInvitable, CARE_DAY_KINDS, careDayCount, childReadiness, DEFAULT_CHILD_READINESS_POLICY, markChildReady, validateChildPolicy, growthDocument, readStoredGrowth,
  type ChildReadinessPolicy, type EveningSlot, type Growth, type GrowthScene } from '../pet/growth';
import { petDatabasePath } from './pet-repository';
import type { EveningDelivery } from '../pet/evening-guidance';
import type { MorningHistory } from '../pet/morning-guidance';
import { CHILD_ASK, type AskEvidence, type AskKind, type AskRecord } from '../pet/child-ask';
import type { QueryPhrase } from '../shared/query-phrase';

/** Growth after hatching on the same pet file (D-089). Open after BabyLifeRepository, which converts
 * the file to v6. Reads baby time and care evidence; writes only the growth row. */
export class GrowthRepository {
  private readonly db: DatabaseSync;
  constructor(directory: string, private readonly now: () => number = Date.now) {
    this.db = new DatabaseSync(petDatabasePath(directory), { allowExtension: false, timeout: 1000 });
    try {
      this.db.exec('PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON');
      if (this.db.prepare('PRAGMA user_version').get()?.user_version !== 7) throw new Error();
      this.read();
    } catch { this.db.close(); throw new Error('GROWTH_STORAGE_INVALID'); }
  }
  private transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const value = work(); this.db.exec('COMMIT'); return value; }
    catch (error) { try { this.db.exec('ROLLBACK'); } catch {} throw error; }
  }
  /** Null until the baby is named. */
  read(): Growth | null {
    const rows = this.db.prepare('SELECT snapshot FROM growth').all();
    const named = this.db.prepare('SELECT 1 FROM baby_life').all().length;
    if (rows.length !== named) throw new Error('GROWTH_STORAGE_INVALID');
    if (!rows.length) return null;
    return Object.freeze(readStoredGrowth(JSON.parse(String(rows[0].snapshot))));
  }
  /** Marks readiness once, from committed baby time and care days. Never changes the stage or scene. */
  prepareIfReady(policy: ChildReadinessPolicy = DEFAULT_CHILD_READINESS_POLICY): Growth | null {
    validateChildPolicy(policy);
    try {
      // Called every minute: once ready (or before naming) answer without taking the write lock.
      const current = this.read();
      if (!current || current.readyAtMs !== null) return current;
      return this.transaction(() => {
        const before = this.read();
        if (!before || before.readyAtMs !== null) return before;
        const now = this.now();
        const life = JSON.parse(String(this.db.prepare('SELECT snapshot FROM baby_life WHERE singleton=1').get()!.snapshot)) as BabyLife;
        validateBabyLife(life);
        // Include the time since the last saved tick (the app may have been closed) without writing baby life.
        const elapsedMs = life.elapsedMs + Math.max(0, now - life.observedAtMs);
        if (elapsedMs < policy.baseMs - policy.maxReductionMs) return before;
        const marks = (kinds: readonly string[]) => kinds.map(() => '?').join(',');
        const times = [
          ...this.db.prepare(`SELECT at_ms FROM baby_experience WHERE kind IN (${marks(CARE_DAY_KINDS.life)})`).all(...CARE_DAY_KINDS.life),
          ...this.db.prepare(`SELECT at_ms FROM baby_social_experience WHERE kind IN (${marks(CARE_DAY_KINDS.social)})`).all(...CARE_DAY_KINDS.social),
        ].map(row => Number(row.at_ms));
        if (!childReadiness(elapsedMs, careDayCount(times), policy).ready) return before;
        const after = markChildReady(before, now);
        this.db.prepare('UPDATE growth SET snapshot=? WHERE singleton=1').run(growthDocument(after));
        return Object.freeze(after);
      });
    } catch { throw new Error('GROWTH_WRITE_FAILED'); }
  }
  /** Only the witnessed growth scene calls this (D-027). Requires stored readiness. */
  becomeChild(): Growth {
    try {
      return this.transaction(() => {
        const before = this.read();
        if (!before) throw new Error('GROWTH_NOT_READY');
        const after = becomeChild(before, this.now());
        if (after !== before) this.db.prepare('UPDATE growth SET snapshot=? WHERE singleton=1').run(growthDocument(after));
        return Object.freeze(after);
      });
    } catch (error) {
      if (error instanceof Error && error.message === 'GROWTH_NOT_READY') throw error;
      throw new Error('GROWTH_WRITE_FAILED');
    }
  }
  /** One watched growth scene (D-089 (2)), saved before the next one plays. */
  witness(scene: GrowthScene): Growth {
    return this.update(before => witnessGrowth(before, scene, this.now()));
  }
  /** Records that today's invite card was shown; false when it may not be shown now. */
  invite(): boolean {
    let shown = false;
    this.update(before => { shown = growthInvitable(before, this.now()); return shown ? markInvited(before, this.now()) : before; });
    return shown;
  }
  inviteAdult(): boolean {
    let invited = false;
    this.update(before => {
      const after = inviteAdult(before, this.now());
      invited = after !== before;
      return after;
    });
    return invited;
  }
  becomeAdult(): Growth { return this.update(before => becomeAdult(before, this.now())); }
  /** Reserve the day before display so restarts do not replay an unsolicited card. */
  reservePreparationOffer(day: string): boolean {
    let reserved = false;
    this.update(before => {
      if (before.stage !== 'adult' || before.proposals?.on === false || (before.preparationOfferedOn ?? '') >= day) return before;
      reserved = true;
      return { ...before, preparationOfferedOn: day, revision: before.revision + 1 };
    });
    return reserved;
  }
  private update(change: (before: Growth) => Growth): Growth {
    try {
      return this.transaction(() => {
        const before = this.read();
        if (!before) throw new Error('GROWTH_NOT_READY');
        const after = change(before);
        if (after === before) return before;
        this.db.prepare('UPDATE growth SET snapshot=? WHERE singleton=1').run(growthDocument(after));
        return Object.freeze(after);
      });
    } catch (error) {
      if (error instanceof Error && ['GROWTH_NOT_READY', 'GROWTH_SCENE_ORDER'].includes(error.message)) throw error;
      throw new Error('GROWTH_WRITE_FAILED');
    }
  }
  /** The child's 「먼저 제안하기」 switch (D-089). */
  setProposals(on: boolean): Growth {
    try {
      return this.transaction(() => {
        const before = this.read();
        if (!before) throw new Error('GROWTH_NOT_CHILD');
        const after = setProposals(before, on, this.now());
        this.db.prepare('UPDATE growth SET snapshot=? WHERE singleton=1').run(growthDocument(after));
        return Object.freeze(after);
      });
    } catch (error) {
      if (error instanceof Error && error.message === 'GROWTH_NOT_CHILD') throw error;
      throw new Error('GROWTH_WRITE_FAILED');
    }
  }
  recordMorningGuidance(history: MorningHistory): Growth {
    return this.update(before => {
      if (before.stage === 'baby') throw new Error('GROWTH_NOT_CHILD');
      return { ...before, morningGuidance: history, revision: before.revision + 1 };
    });
  }
  /** Change the phrase list against the latest committed growth row. */
  changeQueryPhrases(change: (before: readonly QueryPhrase[]) => readonly QueryPhrase[]): readonly QueryPhrase[] {
    return this.update(before => {
      if (before.stage === 'baby') throw new Error('GROWTH_NOT_CHILD');
      const current = before.queryPhrases ?? [];
      const queryPhrases = change(current);
      return queryPhrases === current ? before : { ...before, queryPhrases, revision: before.revision + 1 };
    }).queryPhrases ?? [];
  }
  reserveEveningChecklistSlot(slot: EveningSlot): boolean {
    let reserved = false;
    this.update(before => {
      const last = before.eveningChecklistPending ?? before.eveningChecklistSlot;
      if (before.stage === 'baby' || before.proposals?.on === false || !afterEveningSlot(slot, last)) return before;
      reserved = true;
      // Carry the older slot forward even if its paint acknowledgment was lost.
      return { ...before, ...(last && { eveningChecklistSlot: last }), eveningChecklistPending: slot, revision: before.revision + 1 };
    });
    return reserved;
  }
  settleEveningChecklistSlot(slot: EveningSlot, delivery: EveningDelivery): Growth {
    return this.update(before => {
      const { eveningChecklistPending: pending, ...settled } = before;
      if (pending?.day !== slot.day || pending.hour !== slot.hour) return before;
      return { ...settled, ...(delivery === 'painted' && { eveningChecklistSlot: pending }), revision: before.revision + 1 };
    });
  }
  /** Care times for the ask lean (last 28 days only). */
  askEvidence(now: number): AskEvidence {
    const since = now - CHILD_ASK.windowDays * 24 * 60 * 60 * 1000;
    const times = (sql: string) => this.db.prepare(sql).all(since).map(row => Number(row.at_ms));
    return {
      touch: times("SELECT at_ms FROM baby_experience WHERE kind IN ('touch','sleep_touch') AND at_ms>=?"),
      touchSocial: times("SELECT at_ms FROM baby_social_experience WHERE kind IN ('praise','reunion') AND at_ms>=?"),
      repeatedTouch: times("SELECT at_ms FROM baby_social_experience WHERE kind='repeated_touch' AND at_ms>=?"),
      play: [...times("SELECT at_ms FROM baby_social_experience WHERE kind='cursor_play' AND at_ms>=?"),
        ...times("SELECT at_ms FROM child_experience WHERE kind='requested_orb_play' AND at_ms>=?")],
      food: times("SELECT at_ms FROM baby_experience WHERE kind='food_offered' AND at_ms>=?"),
    };
  }
  /** The child's asks since a time, oldest first. */
  askHistory(sinceMs: number): AskRecord[] {
    return this.db.prepare("SELECT ask, outcome, at_ms FROM child_experience WHERE kind='ask' AND at_ms>=? ORDER BY at_ms").all(sinceMs)
      .map(row => ({ kind: row.ask as AskKind, outcome: row.outcome as AskRecord['outcome'], atMs: Number(row.at_ms) }));
  }
  /** One row per finished ask, written when it is answered or goes by; only a child asks. */
  recordAsk(record: AskRecord): void {
    if (this.read()?.childSinceMs == null) throw new Error('GROWTH_NOT_CHILD');
    if (!['touch', 'play', 'food'].includes(record.kind) || !['answered', 'passed'].includes(record.outcome) ||
        !Number.isSafeInteger(record.atMs) || record.atMs < 0) throw new Error('INVALID_ASK');
    try { this.db.prepare("INSERT INTO child_experience(kind,ask,outcome,at_ms) VALUES('ask',?,?,?)").run(record.kind, record.outcome, record.atMs); }
    catch { throw new Error('GROWTH_WRITE_FAILED'); }
  }
  close(): void { this.db.close(); }
}
