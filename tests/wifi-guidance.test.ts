import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { WIFI_GUIDANCE, WifiGuidance } from '../src/pet/wifi-guidance';

const { offlineMs, handoffMs, visibleMs } = WIFI_GUIDANCE;

function fixture(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const seen: string[] = [];
  const state = { quiet: false, rendererReady: true };
  const guidance = new WifiGuidance({
    now: Date.now,
    after(ms, callback) {
      const timer = setTimeout(callback, ms);
      return () => clearTimeout(timer);
    },
    quiet: () => state.quiet,
    show: () => {
      if (!state.rendererReady) return false;
      seen.push('show');
      return true;
    },
    hide: () => { seen.push('hide'); },
  });
  return {
    guidance, seen, state,
    paths: (wifi: boolean | null, other: boolean | null = false, wifiLink = wifi) =>
      guidance.observe({ wifiLink, wifi, other }),
    advance: (ms: number) => t.mock.timers.tick(ms),
  };
}

test('startup offline is silent; a witnessed Wi-Fi outage displays exactly once after 30 seconds', t => {
  const f = fixture(t);
  f.paths(false, null);
  f.paths(false);
  f.advance(offlineMs * 2);
  assert.deepEqual(f.seen, []);
  f.paths(true);
  f.paths(false);
  f.advance(offlineMs - 1);
  f.paths(false); // Duplicate changes do not restart the wait.
  assert.deepEqual(f.seen, []);
  f.advance(1);
  assert.deepEqual(f.seen, ['show']);
  f.advance(visibleMs - 1);
  assert.deepEqual(f.seen, ['show']);
  f.advance(1);
  f.paths(false);
  f.advance(offlineMs);
  assert.deepEqual(f.seen, ['show', 'hide']);
});

test('Wi-Fi reconnection cancels an intermittent drop and rearms after a displayed outage', t => {
  const f = fixture(t);
  f.paths(true);
  f.paths(false);
  f.advance(offlineMs - 1);
  f.paths(true);
  f.paths(false);
  f.advance(offlineMs - 1);
  assert.deepEqual(f.seen, []);
  f.advance(1);
  f.paths(true);
  assert.deepEqual(f.seen, ['show', 'hide']);
  f.paths(false);
  f.advance(offlineMs);
  assert.deepEqual(f.seen, ['show', 'hide', 'show']);
});

test('an alternate route defers the notice without resetting the Wi-Fi timer', t => {
  const f = fixture(t);
  f.paths(true, true);
  f.paths(false, true);
  f.advance(offlineMs - 1);
  assert.deepEqual(f.seen, []);
  f.advance(1);
  assert.deepEqual(f.seen, []);
  f.paths(false, null);
  assert.deepEqual(f.seen, []);
  f.paths(false);
  f.advance(handoffMs - 1);
  assert.deepEqual(f.seen, []);
  f.advance(1);
  assert.deepEqual(f.seen, ['show'], 'Wi-Fi was already down over 30 seconds and both paths stayed down');
  f.paths(false, true);
  f.paths(false);
  f.advance(offlineMs);
  assert.deepEqual(f.seen, ['show', 'hide'], 'only a Wi-Fi reconnection rearms the notice');
});

test('Ethernet-to-Wi-Fi handoff is quiet even when the unavailable event arrives first', t => {
  const f = fixture(t);
  f.paths(true, true);
  f.paths(false, true);
  f.advance(offlineMs - 100);
  f.paths(false, false);
  f.advance(100);
  assert.deepEqual(f.seen, [], 'the handoff window also covers the original outage deadline');
  f.advance(handoffMs - 101);
  f.paths(true, false);
  f.advance(handoffMs);
  assert.deepEqual(f.seen, []);
  f.paths(true, true);
  f.paths(false, true);
  f.advance(offlineMs);
  f.paths(false, false);
  f.advance(handoffMs / 2);
  f.paths(false, true);
  f.paths(false, false);
  f.advance(handoffMs / 2);
  assert.deepEqual(f.seen, [], 'a new path update must restart the stabilization period');
  f.advance(handoffMs / 2);
  assert.deepEqual(f.seen, ['show']);
});

test('losing all IP routes with the Wi-Fi link up stays silent; physical loss starts its own 30 seconds', t => {
  const f = fixture(t);
  f.paths(true, true);
  f.paths(false, false, true);
  f.advance(offlineMs + handoffMs);
  assert.deepEqual(f.seen, []);
  f.paths(false, false, false);
  f.advance(offlineMs - 1);
  assert.deepEqual(f.seen, []);
  f.advance(1);
  assert.deepEqual(f.seen, ['show']);
  f.paths(false, false, true);
  assert.deepEqual(f.seen, ['show', 'hide'], 'restoring the physical link dismisses before IP returns');
});

test('unknown link data never starts or resumes an outage from stale history', t => {
  const f = fixture(t);
  f.paths(true, true, null);
  f.paths(false, false, false);
  f.advance(offlineMs + handoffMs);
  assert.deepEqual(f.seen, []);
  f.paths(false, false, true);
  f.paths(false, false, false);
  f.advance(offlineMs - 1);
  f.paths(false, false, null);
  f.paths(false, false, false);
  f.advance(offlineMs + handoffMs);
  assert.deepEqual(f.seen, []);
});

test('link down alone waits until macOS confirms that neither IP route is available', t => {
  const f = fixture(t);
  f.paths(true, true);
  f.paths(true, false, false);
  f.advance(offlineMs + handoffMs);
  f.paths(null, false, false);
  f.advance(handoffMs);
  assert.deepEqual(f.seen, []);
  f.paths(false, false, false);
  f.advance(handoffMs);
  assert.deepEqual(f.seen, ['show']);
});

test('quiet mode drops pending and current notices without replay on exit', t => {
  const f = fixture(t);
  f.paths(true);
  f.state.quiet = true;
  f.paths(false, true);
  f.state.quiet = false;
  f.advance(offlineMs);
  f.paths(false);
  f.advance(offlineMs);
  assert.deepEqual(f.seen, []);
  f.paths(true);
  f.paths(false);
  f.advance(offlineMs - 1);
  f.state.quiet = true;
  f.guidance.suppress();
  f.state.quiet = false;
  f.advance(offlineMs);
  assert.deepEqual(f.seen, []);
  f.paths(true);
  f.paths(false);
  f.advance(offlineMs);
  f.state.quiet = true;
  f.guidance.suppress();
  f.advance(visibleMs);
  assert.deepEqual(f.seen, ['show', 'hide']);
});

test('quiet flag is checked again at the deadline', t => {
  const f = fixture(t);
  f.paths(true);
  f.paths(false);
  f.state.quiet = true;
  f.advance(offlineMs);
  f.state.quiet = false;
  f.paths(false);
  f.advance(offlineMs);
  assert.deepEqual(f.seen, []);
});

test('lost monitoring and a skipped renderer cannot replay a notice', t => {
  const f = fixture(t);
  f.paths(true);
  f.paths(false);
  f.advance(offlineMs - 1);
  f.paths(null, null);
  f.paths(false);
  f.advance(offlineMs);
  assert.deepEqual(f.seen, []);
  f.paths(true);
  f.paths(false);
  f.state.rendererReady = false;
  f.advance(offlineMs);
  f.state.rendererReady = true;
  f.paths(false);
  f.advance(offlineMs);
  assert.deepEqual(f.seen, []);
});
