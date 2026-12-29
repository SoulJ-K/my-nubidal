import { chmodSync, closeSync, lstatSync, mkdirSync, openSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { readStoredRecurrence, type RecurrenceRecord, type ScheduleDraft, type ScheduleRecord, type Weekday } from '../shared/schedule';
import type { SystemDelivery } from '../shared/timer';
import { normalizePageUrl } from '../shared/page-link';
import { readLinkBundle, type LinkSnapshot } from '../shared/bundle-links';

import { appLinkName, readAppLink } from '../shared/app-link';

const APP_ID = 0x4a505333;
export const scheduleDatabasePath = (directory: string) => path.join(directory, 'assistant', 'schedules.sqlite3');
const ID = /^[\w-]{1,80}$/;
const frozen = <T>(value: T): T => {
  if (value && typeof value === 'object') { for (const child of Object.values(value)) frozen(child); Object.freeze(value); }
  return value;
};
// v2 adds weekday repeat rules; an occurrence row points at the rule that produced it.
const recurrenceSchema = `
  CREATE TABLE recurrences (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('alarm','reminder')), content TEXT NOT NULL,
    days TEXT NOT NULL, hour INTEGER NOT NULL CHECK(hour BETWEEN 0 AND 23), minute INTEGER NOT NULL CHECK(minute BETWEEN 0 AND 59),
    label TEXT NOT NULL, time_zone TEXT NOT NULL, created_at INTEGER NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('active','stopped'))
  ) STRICT;
  ALTER TABLE schedules ADD COLUMN recurrence_id TEXT REFERENCES recurrences(id);`;

// v3 adds calendar-month repeats, with explicit handling for days 29–31.
const monthlySchema = `
  ALTER TABLE recurrences ADD COLUMN day_of_month INTEGER CHECK(day_of_month IS NULL OR (day_of_month BETWEEN 1 AND 31 AND days = ''));
  ALTER TABLE recurrences ADD COLUMN short_month TEXT CHECK(
    CASE
      WHEN day_of_month IS NULL OR day_of_month <= 28 THEN short_month IS NULL
      ELSE short_month IS NOT NULL AND short_month IN ('skip','last-day')
    END
  );`;

/** Independent failure boundary: neither pet nor timer storage is migrated. */
export class ScheduleRepository {
  private db: DatabaseSync;
  private revisionQuery?: StatementSync;
  private rollbacks = 0;
  // Rows validated once per revision (including the time-zone check); periodic reads reuse them.
  private rowsCache?: { revision: string; rows: readonly ScheduleRecord[] };
  private rulesCache?: { revision: string; rules: readonly RecurrenceRecord[] };
  constructor(directory: string) {
    const file = scheduleDatabasePath(directory);
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    let created = false;
    try { const fd = openSync(file, 'wx', 0o600); closeSync(fd); created = true; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw new Error('SCHEDULE_STORAGE_FAILED'); }
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || (!created && stat.size === 0)) throw new Error('SCHEDULE_STORAGE_INVALID');
    this.db = new DatabaseSync(file, { allowExtension: false, timeout: 1000 });
    try {
      this.db.exec('PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL');
      if (created) this.db.exec(`BEGIN IMMEDIATE;
        CREATE TABLE schedules (
          id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('alarm','reminder')),
          content TEXT NOT NULL, due_at INTEGER NOT NULL, local_date_time TEXT NOT NULL,
          time_zone TEXT NOT NULL, utc_offset_minutes INTEGER NOT NULL, created_at INTEGER NOT NULL,
          status TEXT NOT NULL CHECK(status IN ('pending','due','cancelled','acknowledged')),
          reason TEXT CHECK(reason IN ('on-time','late','recovered')),
          system_delivery TEXT NOT NULL CHECK(system_delivery IN ('not-requested','requested','shown','failed','unsupported','unknown')),
          app_displayed INTEGER NOT NULL CHECK(app_displayed IN (0,1))
        ) STRICT;
        ${recurrenceSchema}
        ${monthlySchema}
        PRAGMA application_id=${APP_ID}; PRAGMA user_version=3; COMMIT;`);
      if (this.db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok' ||
          this.db.prepare('PRAGMA application_id').get()?.application_id !== APP_ID) throw new Error('SCHEDULE_STORAGE_INVALID');
      const version = this.db.prepare('PRAGMA user_version').get()?.user_version;
      if (version === 1 || version === 2) {
        // Keep the original database before the transactional upgrade.
        if (version === 1)
          for (const row of this.db.prepare('SELECT * FROM schedules').all()) this.read({ ...row, recurrence_id: null }, new Map());
        const backup = `${file}.v${version}-backup-${Date.now()}-${process.pid}`;
        this.db.prepare('VACUUM INTO ?').run(backup);
        chmodSync(backup, 0o600);
        this.transaction(() => {
          if (version === 1) this.db.exec(recurrenceSchema);
          this.db.exec(`${monthlySchema} PRAGMA user_version=3;`);
        });
      } else if (version !== 3) throw new Error('SCHEDULE_STORAGE_INVALID');
      // Separate link tables retain existing per-item and per-series links during the upgrade.
      this.db.exec(`CREATE TABLE IF NOT EXISTS schedule_pages (
        scope TEXT NOT NULL CHECK(scope IN ('schedule', 'repeat')),
        owner_id TEXT NOT NULL, url TEXT NOT NULL, PRIMARY KEY(scope, owner_id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS schedule_apps (
        scope TEXT NOT NULL CHECK(scope IN ('schedule', 'repeat')),
        owner_id TEXT NOT NULL, path TEXT NOT NULL, PRIMARY KEY(scope, owner_id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS schedule_link_bundles (
        scope TEXT NOT NULL CHECK(scope IN ('schedule', 'repeat')),
        owner_id TEXT NOT NULL, document TEXT NOT NULL, PRIMARY KEY(scope, owner_id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS manual_repeat_pages (
        recurrence_id TEXT PRIMARY KEY REFERENCES recurrences(id)
      ) STRICT`);
      this.all(); this.recurrences();
    } catch { this.db.close(); throw new Error('SCHEDULE_STORAGE_INVALID'); }
  }
  transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const value = work(); this.db.exec('COMMIT'); return value; }
    catch (error) { this.rollbacks++; this.db.exec('ROLLBACK'); throw error; }
  }
  /** Changes whenever stored rows may have changed: own writes, other connections' commits, rollbacks. No row reads. */
  revision(): string {
    const row = (this.revisionQuery ??= this.db.prepare('SELECT total_changes() AS t, data_version AS d FROM pragma_data_version')).get();
    return `${row?.t}.${row?.d}.${this.rollbacks}`;
  }
  private read(row: Record<string, unknown>, rules: Map<string, RecurrenceRecord>): ScheduleRecord {
    if (typeof row.id !== 'string' || !ID.test(row.id) ||
        !['alarm','reminder'].includes(String(row.kind)) || typeof row.content !== 'string' ||
        row.content.length < 1 || row.content.length > 120 || !Number.isSafeInteger(row.due_at) ||
        !Number.isSafeInteger(row.created_at) || Number(row.due_at) <= Number(row.created_at) ||
        typeof row.local_date_time !== 'string' || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(row.local_date_time) ||
        typeof row.time_zone !== 'string' || !row.time_zone || !Number.isInteger(row.utc_offset_minutes) ||
        Math.abs(Number(row.utc_offset_minutes)) > 840 ||
        !['pending','due','cancelled','acknowledged'].includes(String(row.status)) ||
        !['not-requested','requested','shown','failed','unsupported','unknown'].includes(String(row.system_delivery)) ||
        ![null,'on-time','late','recovered'].includes(row.reason as null | string) || ![0,1].includes(row.app_displayed as number) ||
        (row.recurrence_id !== null && (typeof row.recurrence_id !== 'string' || !rules.has(row.recurrence_id))))
      throw new Error('SCHEDULE_STORAGE_INVALID');
    const due = new Date(Number(row.due_at));
    const local = new Date(Number(row.due_at) + Number(row.utc_offset_minutes) * 60000);
    if (!Number.isFinite(due.getTime()) || !Number.isFinite(local.getTime()) ||
        local.toISOString().slice(0,16).replace('T',' ') !== row.local_date_time)
      throw new Error('SCHEDULE_STORAGE_INVALID');
    try { new Intl.DateTimeFormat('en', { timeZone: row.time_zone }); }
    catch { throw new Error('SCHEDULE_STORAGE_INVALID'); }
    const rule = row.recurrence_id === null ? null : rules.get(row.recurrence_id as string)!;
    const appName = appLinkName(readAppLink(row.app_path)?.path);
    const links = typeof row.link_bundle === 'string' ? readLinkBundle(row.link_bundle) : null;
    const bundleLinkCount = links?.length ?? 0;
    const hasPage = !!normalizePageUrl(row.page_url);
    const repeatPageCount = rule ? links?.filter(link => link.kind === 'web').length ?? Number(hasPage) : 0;
    return { id: row.id, kind: row.kind as ScheduleRecord['kind'], content: row.content,
      dueAt: Number(row.due_at), localDateTime: row.local_date_time, timeZone: row.time_zone,
      utcOffsetMinutes: Number(row.utc_offset_minutes), createdAt: Number(row.created_at),
      status: row.status as ScheduleRecord['status'], reason: row.reason as ScheduleRecord['reason'],
      systemDelivery: row.system_delivery as SystemDelivery, appDisplayed: row.app_displayed === 1,
      recurrence: rule ? { id: rule.id, label: rule.label } : null,
      ...(hasPage ? { hasPage: true as const } : {}), ...(appName ? { appName } : {}),
      ...(repeatPageCount ? { repeatPageCount } : {}),
      ...(bundleLinkCount ? { bundleLinkCount } : {}) };
  }
  oneTime(id: string): ScheduleRecord | undefined {
    const row = this.db.prepare(`SELECT s.*, p.url AS page_url, a.path AS app_path, b.document AS link_bundle FROM schedules s
      LEFT JOIN schedule_pages p ON p.scope='schedule' AND p.owner_id=s.id
      LEFT JOIN schedule_apps a ON a.scope='schedule' AND a.owner_id=s.id
      LEFT JOIN schedule_link_bundles b ON b.scope='schedule' AND b.owner_id=s.id
      WHERE s.id=? AND s.recurrence_id IS NULL`).get(id);
    return row ? this.read(row, new Map()) : undefined;
  }
  /** Validated rows, re-read only after a change. Records are frozen; copy one before changing it. */
  all(): ScheduleRecord[] {
    const revision = this.revision();
    if (this.rowsCache?.revision !== revision) {
      const rules = new Map(this.recurrences().map(rule => [rule.id, rule]));
      this.rowsCache = { revision, rows: this.db.prepare(`SELECT s.*, p.url AS page_url, a.path AS app_path, b.document AS link_bundle FROM schedules s
        LEFT JOIN schedule_pages p ON p.scope = CASE WHEN s.recurrence_id IS NULL THEN 'schedule' ELSE 'repeat' END
        AND p.owner_id = coalesce(s.recurrence_id, s.id)
        LEFT JOIN schedule_apps a ON a.scope = CASE WHEN s.recurrence_id IS NULL THEN 'schedule' ELSE 'repeat' END
        AND a.owner_id = coalesce(s.recurrence_id, s.id)
        LEFT JOIN schedule_link_bundles b ON b.scope = CASE WHEN s.recurrence_id IS NULL THEN 'schedule' ELSE 'repeat' END
        AND b.owner_id = coalesce(s.recurrence_id, s.id)
        ORDER BY s.due_at, s.id`).all().map(row => frozen(this.read(row, rules))) };
    }
    return [...this.rowsCache.rows];
  }
  insert(draft: Omit<ScheduleDraft, 'recurrence'>, now: number, recurrenceId: string | null = null): void {
    this.db.prepare(`INSERT INTO schedules VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, 'not-requested', 0, ?)`)
      .run(draft.id, draft.kind, draft.content, draft.dueAt, draft.localDateTime, draft.timeZone, draft.utcOffsetMinutes, now, recurrenceId);
  }
  pageUrl(row: ScheduleRecord): string | null {
    const scope = row.recurrence ? 'repeat' : 'schedule', owner = row.recurrence?.id ?? row.id;
    return normalizePageUrl(this.db.prepare('SELECT url FROM schedule_pages WHERE scope=? AND owner_id=?').get(scope, owner)?.url);
  }
  // Old and newly created repeats default to automatic opening. Only opt-outs need a row.
  autoOpenPages(ruleId: string): boolean {
    return !this.db.prepare('SELECT 1 FROM manual_repeat_pages WHERE recurrence_id=?').get(ruleId);
  }
  setAutoOpenPages(ruleId: string, enabled: boolean): void {
    if (enabled) this.db.prepare('DELETE FROM manual_repeat_pages WHERE recurrence_id=?').run(ruleId);
    else this.db.prepare('INSERT OR IGNORE INTO manual_repeat_pages VALUES (?)').run(ruleId);
  }
  setPageUrl(row: ScheduleRecord, url: string | null, autoOpen?: boolean): boolean {
    if (autoOpen === undefined) return this.writePageUrl(row, url);
    const rule = row.recurrence;
    if (!rule || typeof autoOpen !== 'boolean' || !url) return false;
    return this.transaction(() => {
      if (!this.writePageUrl(row, url)) return false;
      this.setAutoOpenPages(rule.id, autoOpen);
      return true;
    });
  }
  private writePageUrl(row: ScheduleRecord, url: string | null): boolean {
    const scope = row.recurrence ? 'repeat' : 'schedule', owner = row.recurrence?.id ?? row.id;
    if (url === null) {
      this.db.prepare('DELETE FROM schedule_pages WHERE scope=? AND owner_id=?').run(scope, owner);
      return true;
    }
    return this.db.prepare(`INSERT INTO schedule_pages SELECT $scope, $owner, $url
      WHERE NOT EXISTS (SELECT 1 FROM schedule_apps WHERE scope=$scope AND owner_id=$owner)
        AND NOT EXISTS (SELECT 1 FROM schedule_link_bundles WHERE scope=$scope AND owner_id=$owner)
      ON CONFLICT(scope, owner_id) DO UPDATE SET url=excluded.url`).run({ $scope: scope, $owner: owner, $url: url }).changes === 1;
  }
  /** The original path column also accepts identified connections, encoded as a document. */
  appLink(row: ScheduleRecord): string | null {
    const scope = row.recurrence ? 'repeat' : 'schedule', owner = row.recurrence?.id ?? row.id;
    const stored = this.db.prepare('SELECT path FROM schedule_apps WHERE scope=? AND owner_id=?').get(scope, owner)?.path;
    return typeof stored === 'string' ? stored : null;
  }
  setAppLink(row: ScheduleRecord, appLink: string | null, expected: string | null): boolean {
    const scope = row.recurrence ? 'repeat' : 'schedule', owner = row.recurrence?.id ?? row.id;
    return this.transaction(() => {
      const current = this.db.prepare("SELECT recurrence_id FROM schedules WHERE id=? AND kind=? AND status!='cancelled'")
        .get(row.id, row.kind);
      if (!current || current.recurrence_id !== (row.recurrence?.id ?? null) || this.appLink(row) !== expected || this.bundle(row) !== null) return false;
      if (appLink === null) {
        this.db.prepare('DELETE FROM schedule_apps WHERE scope=? AND owner_id=?').run(scope, owner);
        return true;
      }
      return this.db.prepare(`INSERT INTO schedule_apps SELECT ?, ?, ?
        WHERE NOT EXISTS (SELECT 1 FROM schedule_pages WHERE scope=? AND owner_id=?)
        ON CONFLICT(scope, owner_id) DO UPDATE SET path=excluded.path`).run(scope, owner, appLink, scope, owner).changes === 1;
    });
  }
  bundle(row: ScheduleRecord): string | null {
    const stored = this.db.prepare('SELECT document FROM schedule_link_bundles WHERE scope=? AND owner_id=?')
      .get(row.recurrence ? 'repeat' : 'schedule', row.recurrence?.id ?? row.id)?.document;
    return typeof stored === 'string' ? stored : null;
  }
  setBundle(row: ScheduleRecord, document: string | null, expected: LinkSnapshot): boolean {
    if (document !== null) readLinkBundle(document);
    const scope = row.recurrence ? 'repeat' : 'schedule', owner = row.recurrence?.id ?? row.id;
    return this.transaction(() => {
      const current = this.db.prepare("SELECT recurrence_id FROM schedules WHERE id=? AND kind=? AND status!='cancelled'")
        .get(row.id, row.kind);
      if (!current || current.recurrence_id !== (row.recurrence?.id ?? null) ||
          this.bundle(row) !== expected.bundle || this.pageUrl(row) !== expected.url || this.appLink(row) !== expected.appLink) return false;
      this.db.prepare('DELETE FROM schedule_pages WHERE scope=? AND owner_id=?').run(scope, owner);
      this.db.prepare('DELETE FROM schedule_apps WHERE scope=? AND owner_id=?').run(scope, owner);
      if (document === null) this.db.prepare('DELETE FROM schedule_link_bundles WHERE scope=? AND owner_id=?').run(scope, owner);
      else this.db.prepare(`INSERT INTO schedule_link_bundles VALUES (?, ?, ?)
        ON CONFLICT(scope, owner_id) DO UPDATE SET document=excluded.document`).run(scope, owner, document);
      return true;
    });
  }
  /** A one-time move transfers the connection to the replacement row. */
  moveLink(oldId: string, newId: string): void {
    this.db.prepare("UPDATE schedule_pages SET owner_id=? WHERE scope='schedule' AND owner_id=?").run(newId, oldId);
    this.db.prepare("UPDATE schedule_apps SET owner_id=? WHERE scope='schedule' AND owner_id=?").run(newId, oldId);
    this.db.prepare("UPDATE schedule_link_bundles SET owner_id=? WHERE scope='schedule' AND owner_id=?").run(newId, oldId);
  }
  /** Move a pending occurrence, keeping links on the same rule even when the occurrence ID changes. */
  reschedule(id: string, occurrence: { dueAt: number; localDateTime: string; utcOffsetMinutes: number },
    replacement?: { id: string; changedAt: number }): boolean {
    // Older skips used the skipped occurrence's future time when creating the next row.
    return this.db.prepare(`UPDATE schedules SET id=?, due_at=?, local_date_time=?, utc_offset_minutes=?,
      created_at=MIN(created_at, COALESCE(?, created_at)) WHERE id=? AND status='pending' AND recurrence_id IS NOT NULL`)
      .run(replacement?.id ?? id, occurrence.dueAt, occurrence.localDateTime, occurrence.utcOffsetMinutes,
        replacement?.changedAt ?? null, id).changes === 1;
  }
  due(id: string, reason: ScheduleRecord['reason'], expectedDueAt?: number): boolean {
    return this.db.prepare("UPDATE schedules SET status='due', reason=? WHERE id=? AND status='pending' AND due_at=coalesce(?, due_at)")
      .run(reason, id, expectedDueAt ?? null).changes === 1;
  }
  cancel(id: string): boolean {
    return this.db.prepare("UPDATE schedules SET status='cancelled' WHERE id=? AND status!='cancelled'").run(id).changes === 1;
  }
  acknowledge(id: string): void {
    this.db.prepare("UPDATE schedules SET status='acknowledged' WHERE id=? AND status='due'").run(id);
  }
  delivery(id: string, state: SystemDelivery): void {
    this.db.prepare("UPDATE schedules SET system_delivery=? WHERE id=? AND reason IS NOT NULL AND status IN ('due','acknowledged','cancelled')").run(state, id);
  }
  displayed(id: string): void {
    this.db.prepare("UPDATE schedules SET app_displayed=1 WHERE id=? AND status='due'").run(id);
  }
  recurrences(): RecurrenceRecord[] {
    const revision = this.revision();
    if (this.rulesCache?.revision !== revision) this.rulesCache = { revision, rules: this.db.prepare('SELECT * FROM recurrences ORDER BY created_at, id').all().map(readStoredRecurrence).map(frozen) };
    return [...this.rulesCache.rules];
  }
  insertRecurrence(rule: RecurrenceRecord): void {
    const days = 'days' in rule ? [...new Set(rule.days)].sort().join('') : '';
    const monthly = 'dayOfMonth' in rule ? rule : null;
    this.db.prepare(`INSERT INTO recurrences (id, kind, content, days, hour, minute, label, time_zone, created_at, status, day_of_month, short_month)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(rule.id, rule.kind, rule.content,
      days, rule.hour, rule.minute, rule.label, rule.timeZone, rule.createdAt, rule.status,
      monthly?.dayOfMonth ?? null, monthly?.shortMonth ?? null);
  }
  changeRecurrenceTime(id: string, hour: number, minute: number): boolean {
    return this.db.prepare("UPDATE recurrences SET hour=?, minute=? WHERE id=? AND status='active'").run(hour, minute, id).changes === 1;
  }
  changeWeeklyRecurrence(id: string, rule: { days: readonly Weekday[]; label: string; hour: number; minute: number }): boolean {
    return this.db.prepare("UPDATE recurrences SET days=?, label=?, hour=?, minute=? WHERE id=? AND status='active' AND day_of_month IS NULL")
      .run(rule.days.join(''), rule.label, rule.hour, rule.minute, id).changes === 1;
  }
  stopRecurrence(id: string): boolean {
    return this.db.prepare("UPDATE recurrences SET status='stopped' WHERE id=? AND status='active'").run(id).changes === 1;
  }
  close(): void { this.db.close(); }
}
