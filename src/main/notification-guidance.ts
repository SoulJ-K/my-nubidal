import { app, shell } from 'electron';
import type { NotificationGuidanceAPI, NotificationPermission } from '../shared/notification-guidance';
import { dockSnackHelperPath } from './dock-snack';

const settingsUrl = 'x-apple.systempreferences:com.apple.Notifications-Settings.extension';

/** Use the app's own bundle identity, never the generic Electron development bundle. */
export function createNotificationGuidance(): NotificationGuidanceAPI {
  let pending: Promise<NotificationPermission> | undefined;
  return {
    read() {
      if (process.platform !== 'darwin' || !app.isPackaged) return Promise.resolve('unavailable');
      if (pending) return pending;
      let readStatus: ((reply: (status: unknown) => void) => void) | undefined;
      try { readStatus = require(dockSnackHelperPath(app.getAppPath())).readNotificationStatus; }
      catch { return Promise.resolve('unavailable'); }
      if (!readStatus) return Promise.resolve('unavailable');

      const read = readStatus;
      let finish!: (status: NotificationPermission) => void;
      const request = new Promise<NotificationPermission>(resolve => { finish = resolve; });
      pending = request;
      // Keep the same request until macOS answers, even after a timeout, so retries
      // cannot accumulate native callbacks if the system service stops responding.
      const timeout = setTimeout(() => finish('error'), 2500);
      const complete = (status: unknown) => {
        clearTimeout(timeout);
        if (pending === request) pending = undefined;
        switch (status) {
          case 'allowed': case 'denied': case 'not-determined': case 'unavailable': case 'error':
            finish(status);
            break;
          default: finish('error');
        }
      };
      try { read(complete); } catch { complete('error'); }
      return request;
    },
    async openSettings() {
      if (process.platform !== 'darwin') return false;
      try { await shell.openExternal(settingsUrl); return true; }
      catch { return false; }
    },
  };
}
