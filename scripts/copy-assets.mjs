import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync } from 'node:fs';

for (const file of ['index.html', 'styles.css', 'wake-motion.css', 'prompt.html', 'prompt.css', 'timer-notice.html', 'hatch-sequence.css', 'hatch.html', 'result-card.html', 'result-card.css', 'snack-picker.html', 'snack-picker.css']) {
  copyFileSync(`src/renderer/${file}`, `dist/src/renderer/${file}`);
}

// Native drag is macOS-only; Linux CI needs no Apple toolchain.
if (process.platform === 'darwin' && !process.argv.includes('--headless')) {
  const { buildDockSnackHelper } = await import('./build-dock-snack-helper.mjs');
  buildDockSnackHelper();
  mkdirSync('dist/native', { recursive: true });
  const macArch = process.arch === 'arm64' ? 'arm64' : 'x86_64';
  execFileSync('/usr/bin/xcrun', ['swiftc', '-O', '-target', `${macArch}-apple-macosx13.0`,
    'scripts/wifi-path-monitor.swift', '-o', 'dist/native/JarvisWifiPathMonitor'], { stdio: 'inherit' });
  if (process.arch === 'arm64') {
    execFileSync('/usr/bin/xcrun', ['swiftc', '-O', '-target', 'arm64-apple-macosx13.0',
      'scripts/apple-interpretation.swift', '-o', 'dist/native/JarvisInterpretation'], { stdio: 'inherit' });
  }
}
