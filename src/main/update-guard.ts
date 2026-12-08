import { existsSync, lstatSync } from 'node:fs';
import path from 'node:path';

/** Public updater payloads only. Stop before opening/migrating any pet store. */
export function updateInProgress(packaged: boolean, executable: string, payload: string): boolean {
  if (!packaged || !existsSync(path.join(payload, 'scripts/lib/mac-update.cjs'))) return false;
  const bundle = path.resolve(path.dirname(executable), '..', '..');
  const lock = path.join(path.dirname(bundle), '.nubidal-update-lock');
  try { lstatSync(lock); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== 'ENOENT'; }
}
