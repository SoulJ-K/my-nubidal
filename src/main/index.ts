import { app } from 'electron';
import { startJarvis } from './app';
import { applyDefaultUserData } from './dev-userdata';
import { installProcessGuard } from './process-guard';
import { macWifiPathMonitor } from './wifi-path-monitor';

// Electron loads the entry module itself; do not gate startup on require.main.
// Launchers (launch.cjs) choose the data folder before requiring this file; a plain `electron .` gets the development folder.
applyDefaultUserData(app);
installProcessGuard();
startJarvis({ wifiMonitor: macWifiPathMonitor(app.getAppPath(), app.isPackaged ? process.resourcesPath : undefined) });
