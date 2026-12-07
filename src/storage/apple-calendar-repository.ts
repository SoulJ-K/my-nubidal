import { closeSync, existsSync, lstatSync, mkdirSync, openSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isConfirmedCalendarTarget, type CalendarEvent, type ConfirmedCalendarTarget } from '../shared/apple-calendar';
import { validTaskDate } from '../shared/task';

export interface CalendarSelection extends ConfirmedCalendarTarget { version: string }
export interface CalendarDelivery {
  key: string;
  target: ConfirmedCalendarTarget;
  event: CalendarEvent;
  uncertain: boolean;
}

function confirmedTarget(value: unknown): ConfirmedCalendarTarget | null {
  if (isConfirmedCalendarTarget(value)) return value;
  if (value && typeof value === 'object' && !('provider' in value) &&
      'confirmedICloudByUser' in value && value.confirmedICloudByUser === true) {
    const legacy = { ...value, provider: 'icloud', confirmedByUser: true };
    if (isConfirmedCalendarTarget(legacy)) return legacy;
  }
  return null;
}

/** This machine's connection and consent to send pending items. Opened only when used. */
export class AppleCalendarRepository {
  private db?: DatabaseSync;
  constructor(private directory: string) {}

  private get file() { return path.join(this.directory, 'assistant/apple-calendar.sqlite3'); }

  private open(): DatabaseSync {
    if (this.db) return this.db;
    const file = this.file;
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    try { closeSync(openSync(file, 'wx', 0o600)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    if (!lstatSync(file).isFile()) throw new Error('APPLE_CALENDAR_STORAGE_INVALID');
    const db = new DatabaseSync(file, { allowExtension: false, timeout: 1000 });
    try {
      db.exec(`PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON;
        CREATE TABLE IF NOT EXISTS connection (id INTEGER PRIMARY KEY CHECK(id=1), target TEXT NOT NULL) STRICT;
        CREATE TABLE IF NOT EXISTS introduction (id INTEGER PRIMARY KEY CHECK(id=1)) STRICT;
        CREATE TABLE IF NOT EXISTS deliveries (key TEXT PRIMARY KEY, payload TEXT NOT NULL,
          state TEXT NOT NULL CHECK(state IN ('ready','uncertain','saved','forgotten'))) STRICT;`);
    } catch (error) { db.close(); throw error; }
    return this.db = db;
  }

  claimIntroduction(): boolean {
    const db = this.open();
    const first = db.prepare('INSERT OR IGNORE INTO introduction VALUES (1)').run().changes === 1;
    // Earlier releases could leave a delivery record after an explicit disconnect.
    return first && !db.prepare('SELECT 1 FROM deliveries LIMIT 1').get();
  }

  target(): CalendarSelection | null {
    if (!this.db && !existsSync(this.file)) return null;
    const row = this.open().prepare('SELECT target FROM connection WHERE id=1').get();
    if (!row) return null;
    const encoded = JSON.parse(String(row.target)) as { version?: unknown } | null;
    const target = confirmedTarget(encoded);
    return target && typeof encoded?.version === 'string' ? { ...target, version: encoded.version } : null;
  }
  setTarget(target: CalendarSelection): void {
    const db = this.open();
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('INSERT INTO connection VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET target=excluded.target')
        .run(JSON.stringify(target));
      db.exec('INSERT OR IGNORE INTO introduction VALUES (1); COMMIT;');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  clearTarget(): void {
    if (!this.db && !existsSync(this.file)) return;
    const db = this.open();
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec('INSERT OR IGNORE INTO introduction SELECT id FROM connection; DELETE FROM connection; COMMIT;');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  disconnect(): void {
    const db = this.open();
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(`INSERT OR IGNORE INTO introduction SELECT id FROM connection;
        DELETE FROM connection;
        UPDATE deliveries SET payload='', state='forgotten' WHERE state IN ('ready','uncertain');
        COMMIT;`);
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  private delivery(row: { [key: string]: unknown }): CalendarDelivery | undefined {
    const { target: encoded, event } = JSON.parse(String(row.payload)) as { target: unknown; event: CalendarEvent };
    const key = String(row.key);
    // Earlier development records had no explicit user confirmation and are never eligible to send.
    const target = confirmedTarget(encoded);
    if (!target) return undefined;
    if (!/^[\w-]{1,96}$/.test(key) || typeof event?.title !== 'string' || !event.title ||
      (event.kind === 'all-day' ? !validTaskDate(event.date) :
        event.kind !== 'timed' || !Number.isSafeInteger(event.at) || !Number.isFinite(new Date(event.at).getTime()) ||
        typeof event.timeZone !== 'string' || !event.timeZone)) throw new Error('APPLE_CALENDAR_STORAGE_INVALID');
    return { key, target, event, uncertain: row.state === 'uncertain' };
  }
  pending(): CalendarDelivery[] {
    if (!this.db && !existsSync(this.file)) return [];
    return this.open().prepare("SELECT * FROM deliveries WHERE state IN ('ready','uncertain') ORDER BY rowid")
      .all().flatMap(row => { const delivery = this.delivery(row); return delivery ? [delivery] : []; });
  }
  get(key: string): CalendarDelivery | undefined {
    const row = this.open().prepare("SELECT * FROM deliveries WHERE key=? AND state IN ('ready','uncertain')").get(key);
    return row && this.delivery(row);
  }
  wasSaved(key: string): boolean {
    return Boolean(this.open().prepare("SELECT 1 FROM deliveries WHERE key=? AND state='saved'").get(key));
  }
  enqueue(key: string, target: ConfirmedCalendarTarget, event: CalendarEvent): void {
    this.open().prepare("INSERT OR IGNORE INTO deliveries VALUES (?, ?, 'ready')")
      .run(key, JSON.stringify({ target, event }));
  }
  unstage(key: string): void {
    this.open().prepare("DELETE FROM deliveries WHERE key=? AND state='ready'").run(key);
  }
  begin(key: string): boolean {
    return this.open().prepare("UPDATE deliveries SET state='uncertain' WHERE key=? AND state='ready'")
      .run(key).changes === 1;
  }
  finish(key: string, state: 'ready' | 'uncertain' | 'saved' | 'forgotten'): void {
    const db = this.open();
    if (state === 'saved' || state === 'forgotten')
      db.prepare("UPDATE deliveries SET state=?, payload='' WHERE key=? AND state IN ('ready','uncertain')").run(state, key);
    else db.prepare("UPDATE deliveries SET state=? WHERE key=? AND state='uncertain'").run(state, key);
  }
  close(): void { this.db?.close(); this.db = undefined; }
}
