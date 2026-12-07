import { spawnSync } from 'node:child_process';
import { testMode } from './lib/test-mode.mjs';
import { runHeadlessTests } from './test-ci.mjs';

// Native runs use Electron's bundled Node for tests that spawn Electron again.
const desktopPlan = [
  ...(process.platform === 'darwin' ? [[['dist/tests/dock-native-smoke.js'], false]] : []),
  [['--test', 'dist/tests/baby-v02.test.js', 'dist/tests/hatch-v02.test.js', 'dist/tests/dock-snack.test.js', 'dist/tests/trash-snack.test.js', 'dist/tests/trash-snack-selection.test.js'], true],
  [['dist/tests/v02-smoke.js'], false],
  [['dist/tests/proposal-smoke.js'], false],
  [['dist/tests/morning-guidance-smoke.js'], false],
  [['dist/tests/child-time-smoke.js'], false],
  [['--test', 'dist/tests/quiet-mode.test.js'], true],
  [['--test', 'dist/tests/pet-visibility.test.js'], true],
  [['dist/tests/pet-visibility-smoke.js'], false],
  [['--test', 'dist/tests/wifi-guidance.test.js'], true],
  [['dist/tests/wifi-guidance-smoke.js'], false],
  [['dist/tests/memo-smoke.js'], false],
  [['dist/tests/query-phrase-smoke.js'], false],
  [['dist/tests/child-weekly-summary-smoke.js'], false],
  [['dist/tests/tasks-smoke.js'], false],
  [['dist/tests/page-link-smoke.js'], false],
  ...(process.platform === 'darwin' ? [[['dist/tests/notification-guidance-smoke.js'], false]] : []),
  [['--test', 'dist/tests/timer-v02.test.js', 'dist/tests/followup.test.js', 'dist/tests/move-proposal.test.js', 'dist/tests/morning-guidance.test.js', 'dist/tests/evening-guidance.test.js', 'dist/tests/notification-queue.test.js', 'dist/tests/v02-integration.test.js'], true],
  [['--test', 'dist/tests/brain.test.js', 'dist/tests/egg-life.test.js'], true],
  [['--test', 'dist/tests/lifecycle.test.js'], true],
  [['--test', 'dist/tests/baby-life.test.js', 'dist/tests/baby-social.test.js', 'dist/tests/growth.test.js', 'dist/tests/child-ask.test.js', 'dist/tests/growth-scene.test.js'], true],
  [['dist/tests/baby-smoke.js'], false],
  [['dist/tests/baby-social-smoke.js'], false],
  [['dist/tests/child-ask-smoke.js'], false],
  [['dist/tests/growth-scene-smoke.js'], false],
  [['dist/tests/child-appearance-smoke.js'], false],
  [['dist/tests/child-snooze-smoke.js'], false],
  [['--test', 'dist/tests/three-way-integration.test.js'], true],
  [['--test', 'dist/tests/hatch-product.test.js'], true],
  [['--test', 'dist/tests/timer.test.js'], true],
  [['--test', 'dist/tests/reminders.test.js', 'dist/tests/recurrence.test.js', 'dist/tests/time-parser.test.js', 'dist/tests/on-device-interpretation.test.js', 'dist/tests/edit-request.test.js'], true],
  [['--test', 'dist/tests/schedule-restart.test.js'], true],
  [['--test', 'dist/tests/timer-restart.test.js'], true],
  [['--test', 'dist/tests/storage.test.js'], true],
  [['--test', 'dist/tests/snapshots.test.js', 'dist/tests/store-formats.test.js'], true],
  [['--test', 'dist/tests/today-summary.test.js', 'dist/tests/tasks.test.js', 'dist/tests/apple-calendar.test.js', 'dist/tests/notification-introduction.test.js', 'dist/tests/google-calendar.test.js', 'dist/tests/page-link.test.js', 'dist/tests/app-link.test.js', 'dist/tests/bundle-links.test.js', 'dist/tests/memos.test.js'], true],
  [['--test', 'dist/tests/idle-refresh.test.js'], true],
  [['--test', 'dist/tests/signing-identity.test.js'], true],
  [['--test', 'dist/tests/startup.test.js'], true],
  [['--test', 'dist/tests/main-error.test.js', 'dist/tests/diagnostics-log.test.js', 'dist/tests/dev-userdata.test.js'], true],
  [['dist/tests/dev-userdata-check.js'], false],
  [['dist/tests/egg-smoke.js'], false],
  [['dist/tests/window-behavior.js'], false],
  [['dist/tests/hatch-smoke.js'], false],
  [['--test', 'dist/tests/notifications-checks.js'], true],
  [['--test', 'dist/tests/egg-onboarding.test.js'], true],
  [['--test', 'dist/tests/baby-onboarding.test.js', 'dist/tests/child-onboarding.test.js'], true],
  [['dist/tests/egg-onboarding-smoke.js'], false],
  [['dist/tests/baby-onboarding-smoke.js'], false],
  [['dist/tests/child-onboarding-smoke.js'], false],
  [['dist/tests/timer-smoke.js'], false],
  [['dist/tests/named-timer-smoke.js'], false],
  [['dist/tests/schedule-smoke.js'], false],
];

const { desktop, filters, env } = testMode({ allowFilter: true });
const build = spawnSync('npm', desktop ? ['run', 'build'] : ['run', 'build', '--', '--headless'],
  { env, stdio: 'inherit', timeout: 120_000 });
if (build.error) throw build.error;
if (build.status !== 0) process.exit(build.status ?? 1);
if (!desktop) {
  const checks = desktopPlan.filter(([, asNode]) => !asNode).map(([args]) => args[0]);
  if (!filters.length) {
    console.log(`데스크톱 검사 진입점 ${checks.length}개 제외. 중첩 앱 실행을 제외한 검사 건수는 결과의 skip에 표시합니다.`);
    for (const file of checks) console.log(`  ${file}`);
  }
  process.exitCode = runHeadlessTests(filters, env);
} else {
  const { default: electron } = await import('electron');
  const selected = desktopPlan.flatMap(([args, asNode]) => {
    if (!filters.length) return [[args, asNode]];
    const requested = args.filter(file => filters.includes(file.split('/').at(-1).replace(/\.js$/, '')));
    return requested.length ? [[asNode ? ['--test', ...requested] : requested, asNode]] : [];
  });
  const matched = selected.flatMap(([args]) => args.filter(file => file !== '--test')
    .map(file => file.split('/').at(-1).replace(/\.js$/, '')));
  if (filters.some(name => !matched.includes(name))) throw new Error('Unknown desktop test name.');
  for (const [args, asNode] of selected) {
    if (asNode) env.ELECTRON_RUN_AS_NODE = '1';
    else delete env.ELECTRON_RUN_AS_NODE;
    const result = spawnSync(electron, args, { env, stdio: 'inherit', timeout: 120_000 });
    if (result.error || result.status !== 0) {
      if (result.error) console.error(result.error.message);
      process.exit(result.status || 1);
    }
  }
}
