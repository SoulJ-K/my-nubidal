import { app, dialog } from 'electron';
import { startJarvis } from './app';
import { applyDefaultUserData } from './dev-userdata';
import { installProcessGuard } from './process-guard';
import { macWifiPathMonitor } from './wifi-path-monitor';
import { updateInProgress } from './update-guard';

// Electron loads the entry module itself; do not gate startup on require.main.
// Launchers (launch.cjs) choose the data folder before requiring this file; a plain `electron .` gets the development folder.
if (updateInProgress(app.isPackaged, process.execPath, app.getAppPath())) {
  void app.whenReady().then(() => {
    dialog.showErrorBox('누비달 업데이트 중입니다', '업데이트가 끝난 뒤 다시 열어 주세요. 중단된 업데이트라면 백업 폴더의 recovery.txt를 먼저 확인해 주세요.');
    app.quit();
  });
} else {
  applyDefaultUserData(app);
  installProcessGuard();
  startJarvis({ wifiMonitor: macWifiPathMonitor(app.getAppPath(), app.isPackaged ? process.resourcesPath : undefined) });
}
