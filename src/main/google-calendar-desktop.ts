import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { safeStorage, shell } from 'electron';
import { googleCalendar, type GoogleCredential } from './google-calendar';
import { googleLoopbackAuthorization, parseGoogleDesktopClient } from './google-calendar-oauth';

export function desktopGoogleCalendar(directory: string) {
  const config = process.env.JARVIS_GOOGLE_OAUTH_CLIENT_FILE || path.join(directory, 'google-calendar-oauth.json');
  const vault = path.join(directory, 'google-calendar-token.enc');
  function read(file: string): Buffer {
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.size > 32_768) throw new Error('GOOGLE_LOCAL_FILE_INVALID');
    return readFileSync(file);
  }
  return googleCalendar({
    client() {
      try { return parseGoogleDesktopClient(JSON.parse(read(config).toString('utf8'))); }
      catch { return null; }
    },
    authorize: googleLoopbackAuthorization(url => shell.openExternal(url)),
    credentials: {
      available: () => safeStorage.isAsyncEncryptionAvailable(),
      async read() {
        let encrypted: Buffer;
        try { encrypted = read(vault); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
          throw error;
        }
        if (!await safeStorage.isAsyncEncryptionAvailable()) throw new Error('GOOGLE_SECURE_STORAGE_UNAVAILABLE');
        const decrypted = await safeStorage.decryptStringAsync(encrypted);
        const value = JSON.parse(decrypted.result) as GoogleCredential | null;
        return value && [value.clientId, value.subject, value.email, value.refresh]
          .every(part => typeof part === 'string' && part.length > 0) ? value : null;
      },
      async write(value, signal) {
        if (!await safeStorage.isAsyncEncryptionAvailable()) throw new Error('GOOGLE_SECURE_STORAGE_UNAVAILABLE');
        const encrypted = await safeStorage.encryptStringAsync(JSON.stringify(value));
        signal?.throwIfAborted();
        mkdirSync(directory, { recursive: true, mode: 0o700 });
        const temp = path.join(directory, 'google-calendar-token-' + randomUUID() + '.tmp');
        try {
          writeFileSync(temp, encrypted, { flag: 'wx', mode: 0o600 });
          renameSync(temp, vault);
        } finally { rmSync(temp, { force: true }); }
      },
      clear() { rmSync(vault, { force: true }); },
    },
  });
}
