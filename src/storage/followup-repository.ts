import { closeSync, lstatSync, mkdirSync, openSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { followupKey, validProposal, type FollowupKey, type FollowupRecord } from '../shared/followup';
import type { QuietCheckpoint } from '../pet/quiet-mode';

const APP_ID = 0x4a504634;
export const followupDatabasePath = (directory: string) => path.join(directory, 'assistant', 'followups.sqlite3');
const integer = (n: unknown) => Number.isSafeInteger(n);
const nullableTime = (n: unknown) => n === null || integer(n);
const answers = [null, 'not-yet', 'done'];
const frozen = <T>(value: T): T => {
  if (value && typeof value === 'object') { for (const child of Object.values(value)) frozen(child); Object.freeze(value); }
  return value;
};
export function validFollowup(value: unknown): value is FollowupRecord {
  if (!value || typeof value !== 'object') return false;
  const r = value as FollowupRecord;
  if (!['timer','alarm','reminder'].includes(r.kind) || typeof r.id !== 'string' || !/^[\w-]{1,80}$/.test(r.id) ||
      typeof r.title !== 'string' || !r.title.trim() || !integer(r.dueAt) || !integer(r.firstProcessedAt) ||
      !nullableTime(r.acknowledgedAt) || !['active','done','cancelled','legacy'].includes(r.status) ||
      r.proposal !== undefined && !validProposal(r.proposal, r.status) ||
      !integer(r.round) || r.round < 0 || !Array.isArray(r.rounds) || r.rounds.length !== r.round + 1 ||
      r.quietThroughRound !== undefined && (!integer(r.quietThroughRound) || r.quietThroughRound < 0 || r.quietThroughRound > r.round + 1) ||
      !nullableTime(r.nextReminderAt) || !nullableTime(r.cardAt) || !integer(r.notYetCount) || r.notYetCount < 0 || r.notYetCount > r.round + 1 ||
      !nullableTime(r.completedAt)) return false;
  if (!r.rounds.every((s,i) => s && s.number === i && integer(s.dueAt) && integer(s.processedAt) && nullableTime(s.acknowledgedAt) &&
      ['not-requested','requested','shown','failed','unsupported','unknown'].includes(s.delivery) && answers.includes(s.answer))) return false;
  if (r.status === 'done' ? r.completedAt === null : r.completedAt !== null) return false;
  if (r.status !== 'active' && (r.nextReminderAt !== null || r.cardAt !== null)) return false;
  if (r.status === 'legacy' && (r.notYetCount !== 0 || r.round !== 0)) return false;
  if (r.undo !== null && (r.status !== 'done' || !r.undo || !integer(r.undo.expiresAt) ||
      !nullableTime(r.undo.nextReminderAt) || !nullableTime(r.undo.cardAt) || !answers.includes(r.undo.answer))) return false;
  return true;
}

/** Small independent ledger. It cannot open or alter timer, schedule or pet data. */
export class FollowupRepository {
  private db: DatabaseSync;
  private revisionQuery?: StatementSync;
  private rollbacks = 0;
  // Rows validated once per revision; periodic reads reuse them instead of parsing every document again.
  private cache?: { revision: string; rows: readonly FollowupRecord[] };
  constructor(directory: string) {
    const file = followupDatabasePath(directory);
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    let created = false;
    try { const fd = openSync(file, 'wx', 0o600); closeSync(fd); created = true; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw new Error('FOLLOWUP_STORAGE_FAILED'); }
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || (!created && stat.size === 0)) throw new Error('FOLLOWUP_STORAGE_INVALID');
    this.db = new DatabaseSync(file, { allowExtension: false, timeout: 1000 });
    try {
      this.db.exec('PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL');
      if (created) this.db.exec(`BEGIN IMMEDIATE;
        CREATE TABLE followups (key TEXT PRIMARY KEY, document TEXT NOT NULL) STRICT;
        PRAGMA application_id=${APP_ID}; PRAGMA user_version=1; COMMIT;`);
      if (this.db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok' ||
          this.db.prepare('PRAGMA application_id').get()?.application_id !== APP_ID ||
          this.db.prepare('PRAGMA user_version').get()?.user_version !== 1) throw new Error('FOLLOWUP_STORAGE_INVALID');
      this.all();
    } catch { this.db.close(); throw new Error('FOLLOWUP_STORAGE_INVALID'); }
  }
  transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = work(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.rollbacks++; this.db.exec('ROLLBACK'); throw error; }
  }
  /** Changes whenever stored rows may have changed: own writes, other connections' commits, rollbacks. No row reads. */
  revision(): string {
    const row = (this.revisionQuery ??= this.db.prepare('SELECT total_changes() AS t, data_version AS d FROM pragma_data_version')).get();
    return `${row?.t}.${row?.d}.${this.rollbacks}`;
  }
  /** Validated rows, re-read only after a change. Records are frozen; copy one before changing it. */
  all(): FollowupRecord[] {
    const revision = this.revision();
    if (this.cache?.revision !== revision) this.cache = { revision, rows: this.db.prepare('SELECT * FROM followups ORDER BY key').all().map(row => {
      const value: unknown = JSON.parse(String(row.document));
      if (!validFollowup(value) || followupKey(value) !== row.key) throw new Error('FOLLOWUP_STORAGE_INVALID');
      return frozen(value);
    }) };
    return [...this.cache.rows];
  }
  // Keyed lookup: the panel sync asks for every past item on every tick, so this must not rescan the ledger.
  get(key: FollowupKey): FollowupRecord | undefined {
    const row = this.db.prepare('SELECT key, document FROM followups WHERE key = ?').get(followupKey(key));
    if (!row) return undefined;
    const value: unknown = JSON.parse(String(row.document));
    if (!validFollowup(value) || followupKey(value) !== row.key) throw new Error('FOLLOWUP_STORAGE_INVALID');
    return value;
  }
  save(record: FollowupRecord): void {
    if (!validFollowup(record)) throw new Error('FOLLOWUP_STORAGE_INVALID');
    this.db.prepare('INSERT INTO followups VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET document=excluded.document')
      .run(followupKey(record), JSON.stringify(record));
  }
  readQuiet(): QuietCheckpoint | null {
    if (!this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='quiet_mode'").get()) return null;
    const row = this.db.prepare('SELECT until, remaining FROM quiet_mode WHERE id=1').get();
    if (!row) return null;
    if (typeof row.until !== 'number' || !integer(row.until) || typeof row.remaining !== 'number' ||
        !integer(row.remaining) || row.remaining < 1 || row.remaining > 86_400_000) throw new Error('QUIET_STORAGE_INVALID');
    return { until: row.until, remaining: row.remaining };
  }
  saveQuiet(checkpoint: QuietCheckpoint | null, muteThrough?: number): void {
    this.transaction(() => {
      this.db.exec('CREATE TABLE IF NOT EXISTS quiet_mode (id INTEGER PRIMARY KEY CHECK(id=1), until INTEGER NOT NULL, remaining INTEGER NOT NULL) STRICT');
      if (checkpoint) this.db.prepare('INSERT INTO quiet_mode VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET until=excluded.until, remaining=excluded.remaining')
        .run(checkpoint.until, checkpoint.remaining);
      else this.db.prepare('DELETE FROM quiet_mode WHERE id=1').run();
      if (muteThrough === undefined) return;
      for (const row of this.all()) {
        // Include a just-completed card whose undo could bring back an older proposal.
        if (row.status !== 'active' && !row.undo) continue;
        const due = row.undo ? row.undo.nextReminderAt : row.nextReminderAt;
        const pendingWasMuted = due !== null && due <= muteThrough;
        if (!pendingWasMuted && (row.kind === 'timer' || row.notYetCount < 2)) continue;
        const throughRound = pendingWasMuted ? row.round + 1 : row.round;
        if (throughRound > (row.quietThroughRound ?? -1)) this.save({ ...row, quietThroughRound: throughRound });
      }
    });
  }
  close(): void { this.db.close(); }
}
