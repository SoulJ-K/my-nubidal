import { DatabaseSync } from 'node:sqlite';
import { petDatabasePath } from './pet-repository';

/** Optional preference in the existing pet DB, covered by existing snapshots/backups. */
export class PetVisibilityRepository {
  constructor(private readonly directory: string) {}

  read(): boolean {
    const db = new DatabaseSync(petDatabasePath(this.directory), { readOnly: true, allowExtension: false, timeout: 1000 });
    try {
      if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='pet_visibility'").get()) return false;
      const rows = db.prepare('SELECT singleton, hidden FROM pet_visibility LIMIT 2').all();
      if (rows.length !== 1 || rows[0].singleton !== 1 || (rows[0].hidden !== 0 && rows[0].hidden !== 1))
        throw new Error('PET_VISIBILITY_INVALID');
      return rows[0].hidden === 1;
    } finally { db.close(); }
  }

  save(hidden: boolean): void {
    const db = new DatabaseSync(petDatabasePath(this.directory), { allowExtension: false, timeout: 1000 });
    try {
      db.exec('PRAGMA synchronous=FULL; PRAGMA trusted_schema=OFF; BEGIN IMMEDIATE');
      db.exec('CREATE TABLE IF NOT EXISTS pet_visibility (singleton INTEGER PRIMARY KEY CHECK(singleton=1), hidden INTEGER NOT NULL CHECK(hidden IN (0,1))) STRICT');
      db.prepare('INSERT INTO pet_visibility VALUES(1, ?) ON CONFLICT(singleton) DO UPDATE SET hidden=excluded.hidden').run(hidden ? 1 : 0);
      db.exec('COMMIT');
    } finally { db.close(); }
  }
}
