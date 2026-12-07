import assert from 'node:assert/strict';
import { app, BrowserWindow } from 'electron';

/**
 * Checks that `action` never moves keyboard focus away from `target` to another
 * window of this app. Another app activating meanwhile (the user switching apps
 * while the smoke test runs) is not a takeover, so only this app's windows count.
 */
export async function assertKeepsFocus(target: BrowserWindow, action: () => Promise<void>) {
  // A dock-hidden app is not activated by focus() alone while another app is frontmost.
  app.focus({ steal: true }); target.focus();
  for (const started = Date.now(); !target.isFocused() && Date.now() - started < 2000;) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.equal(BrowserWindow.getFocusedWindow(), target, 'precondition: the typing window has keyboard focus');
  const changes: string[] = [];
  const onFocus = (_event: Electron.Event, win: BrowserWindow) => changes.push(win === target ? 'target' : `window ${win.id} ${win.getTitle()}`);
  const onResign = () => changes.push('app resigned');
  app.on('browser-window-focus', onFocus); app.on('did-resign-active', onResign);
  try { await action(); }
  finally { app.off('browser-window-focus', onFocus); app.off('did-resign-active', onResign); }
  assert.deepEqual(changes.filter(change => change.startsWith('window ')), [], 'no other app window may take focus');
  if (!changes.includes('app resigned')) assert.equal(BrowserWindow.getFocusedWindow(), target);
}
