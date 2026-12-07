import { spawn } from 'node:child_process';
import path from 'node:path';
import { createInterface } from 'node:readline';
import type { WifiPaths } from '../pet/wifi-guidance';

export type WifiPathMonitor = (observe: (paths: WifiPaths) => void, failed: () => void) => () => void;
export const WIFI_MONITOR_RETRY_MS = 1_000;
const pathKinds = { l: 'wifiLink', w: 'wifi', o: 'other' } as const;

export function macWifiPathMonitor(appPath: string, resourcesPath?: string): WifiPathMonitor | undefined {
  if (process.platform !== 'darwin') return undefined;
  const executable = resourcesPath
    ? path.join(resourcesPath, '../Helpers/JarvisWifiPathMonitor')
    : path.join(appPath, 'dist/native/JarvisWifiPathMonitor');
  return (observe, failed) => {
    const helper = spawn(executable, [], { stdio: ['pipe', 'pipe', 'ignore'] });
    const lines = createInterface({ input: helper.stdout });
    let paths: WifiPaths = { wifiLink: null, wifi: null, other: null };
    let stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      lines.close();
      helper.stdin.destroy();
      if (helper.pid && helper.exitCode === null && helper.signalCode === null) helper.kill();
    };
    const unavailable = () => {
      if (stopped) return;
      stop();
      // Any exit while the parent still owns the session is unexpected, even exit 0.
      failed();
    };
    lines.on('line', line => {
      if (stopped || !/^[lwo][01?]$/.test(line)) return;
      const kind = pathKinds[line[0] as keyof typeof pathKinds];
      const available = line[1] === '?' ? null : line[1] === '1';
      if (paths[kind] === available) return;
      paths = { ...paths, [kind]: available };
      observe(paths);
    });
    helper.stdin.on('error', unavailable);
    lines.on('error', unavailable);
    helper.on('error', unavailable);
    helper.on('exit', unavailable);
    return stop;
  };
}
