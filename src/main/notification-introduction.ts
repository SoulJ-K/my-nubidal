import { closeSync, existsSync, mkdirSync, openSync } from 'node:fs';
import path from 'node:path';
import type { NotificationPermission } from '../shared/notification-guidance';
import { NOTIFICATION_INTRODUCTION_MARKER } from '../storage/store-formats';

/** Device-local notice history. Reading permission never requests it or changes system settings. */
export class NotificationIntroduction {
  private checked = false;
  private pending = false;
  private readonly file: string;

  constructor(directory: string) {
    this.file = path.join(directory, NOTIFICATION_INTRODUCTION_MARKER);
  }

  async claim(suitable: () => boolean, read: () => Promise<NotificationPermission>): Promise<boolean> {
    if (this.checked || this.pending || !suitable()) return false;
    if (existsSync(this.file)) { this.checked = true; return false; }
    this.pending = true;
    try {
      let permission: NotificationPermission;
      try { permission = await read(); } catch { permission = 'error'; }
      if (permission === 'unavailable' || permission === 'error') {
        this.checked = true;
        return false;
      }
      if (permission === 'not-determined' && !suitable()) return false;
      mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      try { closeSync(openSync(this.file, 'wx', 0o600)); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        this.checked = true;
        return false;
      }
      this.checked = true;
      return permission === 'not-determined';
    } finally { this.pending = false; }
  }
}
