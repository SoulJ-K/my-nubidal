// Native desktop tests must be selected on the command line, never inherited
// from an unrelated shell or CI environment.
export function testMode({ allowDesktop = true, allowFilter = false } = {}) {
  const args = process.argv.slice(2);
  const desktop = allowDesktop && args[0] === '--desktop';
  if (desktop) args.shift();
  const filters = allowFilter && args[0] === '--only' ? args.slice(1) : [];
  if ((args.length && !filters.length) || filters.some(name => !/^[a-z][a-z0-9.-]*$/.test(name)))
    throw new Error('지원하지 않는 검사 옵션입니다.');
  const env = { ...process.env, TZ: 'Asia/Seoul' };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.JARVIS_TEST_DESKTOP;
  delete env.JARVIS_NATIVE_NOTIFICATION_TEST;
  if (desktop) env.JARVIS_TEST_DESKTOP = '1';
  return { desktop, filters, env };
}
