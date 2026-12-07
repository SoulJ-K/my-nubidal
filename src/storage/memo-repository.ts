import { closeSync, lstatSync, mkdirSync, openSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { validateMemo, type MemoRecord } from '../shared/memo';

const APP_ID = 0x4a504d35;
export const memoDatabasePath = (directory: string) => path.join(directory, 'assistant', 'memos.sqlite3');

/**
 * The child's 「기억해 줘」 board (D-091 ②), its own small file beside the assistant stores. The file is made only
 * when the first memo is saved, so a baby, or a pet that never saved one, has no new file and older builds and their
 * backup tools keep working (ADR-001). Deleted rows are overwritten in place (secure_delete): a removed memo does not
 * linger in the file's free pages. It cannot open or alter any other store.
 */
export class MemoRepository {
  private constructor(private db: DatabaseSync) {}
  /** The existing board, or null when there is none yet and `create` is false. */
  static open(directory: string, { create = false } = {}): MemoRepository | null {
    const file = memoDatabasePath(directory);
    let created = false;
    try { lstatSync(file); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('MEMO_STORAGE_FAILED');
      if (!create) return null;
      mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      try { const fd = openSync(file, 'wx', 0o600); closeSync(fd); created = true; }
      catch (failure) { if ((failure as NodeJS.ErrnoException).code !== 'EEXIST') throw new Error('MEMO_STORAGE_FAILED'); }
    }
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || (!created && stat.size === 0)) throw new Error('MEMO_STORAGE_INVALID');
    const db = new DatabaseSync(file, { allowExtension: false, timeout: 1000 });
    try {
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON');
      if (created) db.exec(`BEGIN IMMEDIATE;
        CREATE TABLE memos (id TEXT PRIMARY KEY, text TEXT NOT NULL, created_at INTEGER NOT NULL) STRICT;
        PRAGMA application_id=${APP_ID}; PRAGMA user_version=1; COMMIT;`);
      if (db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok' ||
          db.prepare('PRAGMA application_id').get()?.application_id !== APP_ID ||
          db.prepare('PRAGMA user_version').get()?.user_version !== 1) throw new Error('MEMO_STORAGE_INVALID');
      const repository = new MemoRepository(db);
      repository.all();
      return repository;
    } catch { db.close(); throw new Error('MEMO_STORAGE_INVALID'); }
  }
  /** Newest first. */
  all(): MemoRecord[] {
    return this.db.prepare('SELECT id, text, created_at FROM memos ORDER BY created_at DESC, id DESC').all().map(row => {
      const record = { id: row.id, text: row.text, createdAt: row.created_at };
      validateMemo(record);
      return record;
    });
  }
  text(id: string): string | undefined {
    return this.db.prepare('SELECT text FROM memos WHERE id = ?').get(id)?.text as string | undefined;
  }
  insert(record: MemoRecord): void {
    validateMemo(record);
    this.db.prepare('INSERT INTO memos VALUES (?, ?, ?)').run(record.id, record.text, record.createdAt);
  }
  /** True when the row existed and is gone. */
  remove(id: string): boolean {
    return Number(this.db.prepare('DELETE FROM memos WHERE id = ?').run(id).changes) === 1;
  }
  close(): void { this.db.close(); }
}
