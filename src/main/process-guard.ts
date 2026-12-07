import { app } from 'electron';
import path from 'node:path';
import { petStageForDiagnostics, recordPetDiagnostic } from './windows';

const FORCE_EXIT_MS = 5_000;
const MESSAGE_LIMIT = 80;
const FRAME_LIMIT = 3;
const REJECTION_CAUSES = 32;

// Compiled to <app>/dist/src/main: frames are reported relative to dist/ in dev, tests and the packaged app.
const CODE_ROOT = path.resolve(__dirname, '../..');

/** Class, redacted message head and app-relative frames only: no names, titles or home paths. */
export function describeMainError(error: unknown, codeRoot = CODE_ROOT): string {
  const type = error instanceof Error ? (error.constructor?.name || 'Error') : typeof error;
  const code = (error as { code?: unknown } | null)?.code;
  const raw = error instanceof Error ? error.message : String(error);
  const message = raw
    // User text (pet names, schedule titles) is mostly non-ASCII or quoted; paths may hold the home folder.
    .replace(/[^\x20-\x7E]+/g, '?')
    .replace(/(["'`])[^"'`]*\1/g, '$1*$1')
    .replace(/(?<![\w.])(?:file:\/\/)?(?:~|[A-Za-z]:)?[\\/]\S*/g, '<path>')
    .replace(/\s+/g, ' ').trim().slice(0, MESSAGE_LIMIT);
  const root = path.resolve(codeRoot) + path.sep;
  const frames: string[] = [];
  for (const line of (error instanceof Error ? error.stack ?? '' : '').split('\n')) {
    // App paths contain spaces ("Jarvis Pet.app"), so take the whole location, not one token.
    const frame = line.trim().replace(/^at\s+/, '');
    const location = frame.endsWith(')') ? frame.slice(frame.lastIndexOf('(') + 1, -1) : frame;
    const file = /^(.*):(\d+):(\d+)$/.exec(location);
    if (!file || !file[1]!.startsWith(root)) continue;
    frames.push(`${file[1]!.slice(root.length).split(path.sep).join('/')}:${file[2]}`);
    if (frames.length === FRAME_LIMIT) break;
  }
  return [
    `type=${type.replace(/[^\w$]/g, '').slice(0, 40) || 'unknown'}`,
    ...(typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,40}$/.test(code) ? [`code=${code}`] : []),
    `stage=${petStageForDiagnostics()}`,
    `uptime=${Math.round(process.uptime())}s`,
    `at=${frames.join(',') || '-'}`,
    `msg="${message.replace(/"/g, "'")}"`,
  ].join(' ');
}

/**
 * Install before startJarvis. A main-process exception leaves state unknown, so the
 * pet never keeps running: it quits through before-quit/will-quit (cleanup and the
 * D-072 quit snapshot), exits non-zero, and is forced out on a second error or a hang.
 * No dialog is shown: a modal would hold the quit and its snapshot until dismissed.
 */
export function installProcessGuard() {
  let exiting = false;
  process.on('uncaughtException', error => {
    try { recordPetDiagnostic(`main_uncaught_exception ${describeMainError(error)}`); } catch { /* keep exiting */ }
    // stderr stays available to test runners and terminal launches; it is not persisted.
    console.error('누비달 주 프로세스 오류:', error);
    if (exiting) { app.exit(1); return; }
    exiting = true;
    setTimeout(() => {
      recordPetDiagnostic('main_error_exit_forced');
      app.exit(1);
    }, FORCE_EXIT_MS);
    // Registered now, so it runs after every quit listener that existed before the error.
    app.once('quit', () => app.exit(1));
    app.quit();
  });
  // Rejections only record (D-080): one failed async notice must not end the pet's life.
  // Electron already keeps running after them; the guard adds a bounded diagnostic line.
  const rejections = new Map<string, number>();
  process.on('unhandledRejection', reason => {
    try {
      const summary = describeMainError(reason);
      const cause = summary.replace(/ (stage|uptime)=\S+/g, '');
      const key = rejections.has(cause) || rejections.size < REJECTION_CAUSES ? cause : 'type=other';
      const count = (rejections.get(key) ?? 0) + 1;
      rejections.set(key, count);
      if (count === 1) {
        recordPetDiagnostic(`main_unhandled_rejection ${summary}`);
        console.error('누비달 처리되지 않은 비동기 오류:', reason);
      } else if ((count & (count - 1)) === 0) {
        // Repeats keep only a count at 2, 4, 8 … so one stuck cause cannot fill the log.
        recordPetDiagnostic(`main_unhandled_rejection_repeated count=${count} ${key.replace(/ msg=.*$/, '')}`);
      }
    } catch { /* Diagnostics must never end the pet. */ }
  });
}
