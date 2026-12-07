import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { testMode } from './lib/test-mode.mjs';

// Only standalone Node entry points. Tests that spawn a native child use
// the desktopTest skip flag at the test case boundary.
const files = [
  'brain', 'egg-life', 'lifecycle', 'baby-life', 'baby-social', 'growth', 'child-ask', 'growth-scene', 'timer', 'reminders', 'storage',
  'timer-v02', 'followup', 'move-proposal', 'morning-guidance', 'evening-guidance', 'quiet-mode', 'pet-visibility', 'wifi-guidance', 'notification-queue', 'v02-integration',
  'dock-snack', 'baby-v02', 'hatch-v02', 'trash-snack', 'trash-snack-selection', 'snapshots', 'recurrence', 'time-parser', 'on-device-interpretation', 'edit-request',
  'today-summary', 'tasks', 'apple-calendar', 'notification-introduction', 'google-calendar', 'page-link', 'app-link', 'bundle-links', 'memos', 'idle-refresh', 'signing-identity', 'diagnostics-log', 'store-formats', 'dev-userdata', 'egg-onboarding', 'baby-onboarding', 'child-onboarding',
  'three-way-integration', 'hatch-product', 'schedule-restart', 'timer-restart', 'startup', 'main-error',
].map(name => `${name}.test`).concat('notifications-checks');

export function runHeadlessTests(filters, env) {
  if (process.versions.electron || Number(process.versions.node.split('.')[0]) !== 24) {
    console.error('비표시 검사에는 독립 실행 Node.js 24가 필요합니다.');
    return 1;
  }
  const selected = filters.length ? filters : files;
  if (selected.some(name => !files.includes(name))) {
    console.error('비표시 검사에서 실행할 수 없는 검사 이름입니다.');
    return 1;
  }
  const result = spawnSync(process.execPath, [
    '--test', '--test-concurrency=1', '--test-timeout=60000', ...selected.map(name => `dist/tests/${name}.js`),
  ], { env, stdio: 'inherit', timeout: 120_000, killSignal: 'SIGKILL' });
  if (result.error) console.error(result.error.message);
  if (result.signal) console.error(`비표시 검사 중단 (${result.signal})`);
  return result.error || result.signal ? 1 : (result.status ?? 1);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { filters, env } = testMode({ allowDesktop: false, allowFilter: true });
  process.exitCode = runHeadlessTests(filters, env);
}
