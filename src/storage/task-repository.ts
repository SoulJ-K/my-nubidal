import { closeSync, lstatSync, mkdirSync, openSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { validateTask, type TaskRecord } from '../shared/task';

const APP_ID = 0x4a505436;
export const taskDatabasePath = (directory: string) => path.join(directory, 'assistant', 'tasks.sqlite3');

/** Optional date-only task store, created on first confirmation. */
export class TaskRepository {
  private constructor(private db: DatabaseSync) {}
  /** The existing board, or null when there is none yet and `create` is false. */
  static open(directory: string, { create = false } = {}): TaskRepository | null {
    const file = taskDatabasePath(directory);
    let created = false;
    try { lstatSync(file); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('TASK_STORAGE_FAILED');
      if (!create) return null;
      mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      try { const fd = openSync(file, 'wx', 0o600); closeSync(fd); created = true; }
      catch (failure) { if ((failure as NodeJS.ErrnoException).code !== 'EEXIST') throw new Error('TASK_STORAGE_FAILED'); }
    }
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || (!created && stat.size === 0)) throw new Error('TASK_STORAGE_INVALID');
    const db = new DatabaseSync(file, { allowExtension: false, timeout: 1000 });
    try {
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON');
      if (created) db.exec(`BEGIN IMMEDIATE;
        CREATE TABLE tasks (id TEXT PRIMARY KEY, document TEXT NOT NULL) STRICT;
        PRAGMA application_id=${APP_ID}; PRAGMA user_version=1; COMMIT;`);
      if (db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok' ||
          db.prepare('PRAGMA application_id').get()?.application_id !== APP_ID ||
          db.prepare('PRAGMA user_version').get()?.user_version !== 1) throw new Error('TASK_STORAGE_INVALID');
      const repository = new TaskRepository(db);
      repository.all();
      return repository;
    } catch { db.close(); throw new Error('TASK_STORAGE_INVALID'); }
  }
  all(): TaskRecord[] {
    return this.db.prepare('SELECT id, document FROM tasks ORDER BY id').all().map(row => this.read(row));
  }
  find(id: string): TaskRecord | undefined {
    const row = this.db.prepare('SELECT id, document FROM tasks WHERE id=?').get(id);
    return row && this.read(row);
  }
  private read(row: Record<string, unknown>): TaskRecord {
    const record: unknown = JSON.parse(String(row.document)); validateTask(record);
    if (record.id !== row.id) throw new Error('TASK_STORAGE_INVALID');
    return record;
  }
  insert(record: TaskRecord): void {
    validateTask(record);
    this.db.prepare('INSERT INTO tasks VALUES (?, ?)').run(record.id, JSON.stringify(record));
  }
  update(record: TaskRecord, previous: TaskRecord): boolean {
    validateTask(record);
    return Number(this.db.prepare('UPDATE tasks SET document=? WHERE id=? AND document=?')
      .run(JSON.stringify(record), record.id, JSON.stringify(previous)).changes) === 1;
  }
  close(): void { this.db.close(); }
}
