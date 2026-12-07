import { appendFileSync, lstatSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// Local diagnostics file: fixed event codes and times only (never a pet id, text, coordinates or a data path).
// Pure Node so the rotation rule is testable without Electron; src/main/windows.ts supplies the userData path.
export const DIAGNOSTIC_FILE = 'pet-diagnostics.log';
/** The previous file after one rotation. Exactly one is kept; the next rotation replaces it (D-080 follow-up, 2026-10-23 audit item 3). */
export const DIAGNOSTIC_ROTATED_FILE = 'pet-diagnostics.1.log';
export const DIAGNOSTIC_LIMIT = 16 * 1024;

/** Append one line; once the file reaches the limit, move it aside as the single kept previous file and start a new one. */
export function appendDiagnosticLine(file: string, line: string, now: () => Date = () => new Date()): void {
  let existing;
  try { existing = lstatSync(file); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    writeFileSync(file, line, { flag: 'wx', mode: 0o600 });
    return;
  }
  if (!existing.isFile() || existing.isSymbolicLink()) return;
  if (existing.size < DIAGNOSTIC_LIMIT) { appendFileSync(file, line, { mode: 0o600 }); return; }
  // rename() replaces the previous rotated file in one step and never follows a link at that name.
  let rotated = true;
  try { renameSync(file, path.join(path.dirname(file), DIAGNOSTIC_ROTATED_FILE)); }
  catch { rotated = false; }
  // If the file could not be moved aside, start over in place as before rather than stop recording.
  const first = `${now().toISOString()} ${rotated ? `diagnostics_rotated previous=${DIAGNOSTIC_ROTATED_FILE}` : 'diagnostics_rotate_failed'}\n`;
  writeFileSync(file, first + line, { flag: rotated ? 'wx' : 'w', mode: 0o600 });
}
