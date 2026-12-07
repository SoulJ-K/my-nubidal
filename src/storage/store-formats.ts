// One list for the automatic snapshot copier and the manual backup tool (scripts/lib/manual-backup.mjs).
// Repository code stays the authority: tests/manual-backup.test.mjs opens every format with the real
// repositories and fails when this list, the snapshots or the backup tool drift from what the app opens.
// The backup tool imports this file directly with Node's type stripping.
import type { DatabaseSync } from 'node:sqlite';

export const CALENDAR_STORE_FILE = 'assistant/apple-calendar.sqlite3';
export const NOTIFICATION_INTRODUCTION_MARKER = 'assistant/notification-introduction-seen';

/** [file, SQLite application_id, format repositories write now, oldest format they still convert,
 * name of the pre-conversion copy (ADR-001): 'plain' = `<file>.v<N>-backup`, 'stamped' = `<file>.v<N>-backup-<ms>-<pid>`,
 * presence: 'required' stores exist in every profile; an 'optional' one only once it holds something (ADR-001 memos). */
export const STORE_FORMATS = [
  ['pet/pet.sqlite3', 0x4a505431, 7, 1, 'plain', 'required'],
  ['assistant/timers.sqlite3', 0x4a505432, 2, 1, 'stamped', 'required'],
  ['assistant/schedules.sqlite3', 0x4a505333, 3, 1, 'stamped', 'required'],
  ['assistant/followups.sqlite3', 0x4a504634, 1, 1, 'stamped', 'required'],
  // The child's 「기억해 줘」 board (D-091 ②): made on the first confirmed memo, so older profiles have none.
  ['assistant/memos.sqlite3', 0x4a504d35, 1, 1, 'stamped', 'optional'],
  ['assistant/tasks.sqlite3', 0x4a505436, 1, 1, 'stamped', 'optional'],
  // Released calendar stores use SQLite's default header values; the schema identifies them.
  [CALENDAR_STORE_FILE, 0, 0, 0, 'stamped', 'optional'],
] as const;

/** Identify the unversioned calendar store without opening it through the app or reading its rows. */
export function hasCalendarStoreSchema(db: DatabaseSync): boolean {
  const objects = db.prepare("SELECT name, type, sql FROM main.sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY name").all();
  if (objects.length < 2 || objects.length > 3 || objects[0].name !== 'connection' ||
      objects[1].name !== 'deliveries' || objects.some(object => object.type !== 'table')) return false;
  const introduction = objects[2];
  // The current repository adds a singleton marker without changing the SQLite header.
  if (introduction && (introduction.name !== 'introduction' || typeof introduction.sql !== 'string' ||
      !/^CREATE TABLE introduction\s*\(\s*id INTEGER PRIMARY KEY CHECK\s*\(\s*id\s*=\s*1\s*\)\s*\)\s*STRICT$/i
        .test(introduction.sql.replace(/\s+/g, ' ')))) return false;
  const tables = db.prepare("SELECT strict, wr FROM pragma_table_list WHERE schema='main' AND name IN ('connection', 'deliveries', 'introduction')").all();
  if (tables.length !== objects.length || tables.some(table => table.strict !== 1 || table.wr !== 0)) return false;
  const columns = db.prepare(`
    SELECT 'connection' AS table_name, cid, name, type, "notnull", pk, hidden FROM pragma_table_xinfo('connection', 'main')
    UNION ALL
    SELECT 'deliveries', cid, name, type, "notnull", pk, hidden FROM pragma_table_xinfo('deliveries', 'main')
    ORDER BY table_name, cid
  `).all();
  const expected = [
    ['id', 'INTEGER', 0, 1],
    ['target', 'TEXT', 1, 0],
    ['key', 'TEXT', 1, 1],
    ['payload', 'TEXT', 1, 0],
    ['state', 'TEXT', 1, 0],
  ];
  return columns.length === expected.length && columns.every((column, index) => {
    const [name, type, required, primaryKey] = expected[index];
    return column.table_name === (index < 2 ? 'connection' : 'deliveries') && column.hidden === 0 &&
      column.name === name && column.type === type && column.notnull === required && column.pk === primaryKey;
  });
}

/** Format N of a pre-conversion copy a repository leaves beside its store, or null for any other name. */
export function upgradeCopyFormat(relative: string): number | null {
  for (const [file, , newest, oldest, naming] of STORE_FORMATS) {
    if (!relative.startsWith(`${file}.v`)) continue;
    const match = (naming === 'plain' ? /^\.v([1-9]\d*)-backup$/ : /^\.v([1-9]\d*)-backup-\d+-\d+$/).exec(relative.slice(file.length));
    const format = match ? Number(match[1]) : NaN;
    if (format >= oldest && format < newest) return format;
  }
  return null;
}
