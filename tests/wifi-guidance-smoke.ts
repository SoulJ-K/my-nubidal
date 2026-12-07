import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { app, BrowserWindow, powerMonitor } from 'electron';
import { createPetWindow, placeBabyAfterHatch, refreshBabyPresentation } from '../src/main/windows';
import { WIFI_MONITOR_RETRY_MS } from '../src/main/wifi-path-monitor';
import { hatchScenes } from '../src/pet/lifecycle';
import { QuietMode } from '../src/pet/quiet-mode';
import { WIFI_GUIDANCE, type WifiPaths } from '../src/pet/wifi-guidance';
import { BabyLifeRepository } from '../src/storage/baby-life-repository';
import { LifecycleRepository } from '../src/storage/lifecycle-repository';
import { loadOrCreateEgg } from '../src/storage/pet-repository';

const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-wifi-screen-'));
app.setPath('userData', directory);
app.setPath('sessionData', directory);
app.on('window-all-closed', () => {});
app.on('quit', () => {
  try { rmSync(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); }
  catch { console.warn('Temporary Wi-Fi screen fixture cleanup incomplete'); }
});
const timeout = setTimeout(() => app.exit(2), 30_000);

void app.whenReady().then(async () => {
  app.dock?.hide();
  powerMonitor.getSystemIdleState = () => 'active';
  const lifecycle = new LifecycleRepository(directory, {
    namePolicy: { trim: true, maxCodePoints: 20 }, developmentTrigger: true,
  });
  let saved = lifecycle.apply(0, { type: 'prepare' });
  for (const scene of hatchScenes) saved = lifecycle.apply(saved.revision, { type: 'witness', scene });
  lifecycle.apply(saved.revision, { type: 'name', name: '시험 펫' });
  const identity = loadOrCreateEgg(directory);
  const baby = new BabyLifeRepository(directory);
  let stage: 'egg' | 'baby' = 'egg';
  let growth: 'baby' | 'child' = 'baby';
  let elapsed = 0;
  const quiet = new QuietMode(() => Date.now(), () => elapsed);
  let observer: ((paths: WifiPaths) => void) | undefined;
  let failMonitor: (() => void) | undefined;
  let starts = 0;
  let stops = 0;
  const timers = new Map<() => void, number>();
  const after = (ms: number, callback: () => void) => {
    timers.set(callback, elapsed + ms);
    return () => { timers.delete(callback); };
  };
  const advance = (ms: number) => {
    assert.ok(timers.size <= 1);
    elapsed += ms;
    for (const [callback, at] of timers) {
      if (at > elapsed) continue;
      timers.delete(callback);
      callback();
    }
  };
  const createWindow = () => createPetWindow({ ...identity, stage }, false, undefined,
    () => ({ ...identity, stage, name: '시험 펫' }), baby, undefined, undefined, undefined, undefined, undefined,
    undefined, () => growth, quiet, {
      monitor: (next, failed) => {
        assert.equal(observer, undefined);
        starts++;
        observer = next;
        failMonitor = failed;
        return () => { observer = undefined; failMonitor = undefined; stops++; };
      },
      after,
      now: () => elapsed,
    });
  const win = await createWindow();
  try {
    const js = (code: string) => win.webContents.executeJavaScript(code);
    const settle = () => js('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    const notice = () => js("document.querySelector('#wifi-notice').textContent");
    const screenVisible = win.isVisible.bind(win);
    const focused = BrowserWindow.getFocusedWindow();
    const text = '와이파이 연결이 끊겼어요';
    const paths = (wifi: boolean, other = false, wifiLink: boolean | null = wifi) => {
      assert.ok(observer, 'synthetic monitor is subscribed');
      observer({ wifiLink, wifi, other });
    };
    const outage = () => { paths(true); paths(false); };
    const expect = async (expected: string) => {
      await settle();
      assert.equal(await notice(), expected);
      assert.equal(screenVisible(), false);
      assert.equal(win.isFocused(), false);
      assert.equal(BrowserWindow.getFocusedWindow(), focused);
    };
    const shot = async (name: string) => {
      const output = process.env.JARVIS_WIFI_SCREENS;
      if (!output) return;
      mkdirSync(output, { recursive: true });
      const frame = await win.webContents.capturePage(undefined, { stayHidden: true });
      assert.equal(frame.isEmpty(), false);
      writeFileSync(path.join(output, name + '.png'), frame.toPNG());
    };
    win.webContents.setBackgroundThrottling(false);
    await expect('');
    assert.equal(observer, undefined, 'never subscribe for the egg');
    stage = 'baby';
    await win.loadFile(path.join(__dirname, '../src/renderer/index.html'));
    await js('window.babyLife.read()');
    assert.equal(await js("document.querySelector('#egg').dataset.growth"), 'baby');
    await expect('');

    outage();
    advance(WIFI_GUIDANCE.offlineMs);
    await expect('');
    assert.equal(timers.size, 0, 'a genuinely hidden pet drops the notice');
    await shot('01-hidden');

    // Simulate display eligibility while retaining the real hidden window and renderer.
    win.isVisible = () => true;
    win.webContents.debugger.attach();
    const motion = (value: string) => win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value }],
    });
    await motion('no-preference');
    paths(false);
    advance(WIFI_GUIDANCE.offlineMs);
    await expect('');
    paths(true, true);
    paths(false, false, true);
    advance(WIFI_GUIDANCE.offlineMs + WIFI_GUIDANCE.handoffMs);
    await expect('');
    await shot('09-ip-only-outage');
    paths(false, false, null);
    paths(false, false, false);
    advance(WIFI_GUIDANCE.offlineMs + WIFI_GUIDANCE.handoffMs);
    await expect('');
    outage();
    advance(WIFI_GUIDANCE.offlineMs - 1);
    await expect('');
    advance(1);
    await expect(text);
    assert.equal(await js("getComputedStyle(document.querySelector('#wifi-notice')).pointerEvents"), 'none');
    await js('new Promise(resolve => setTimeout(resolve, 300))');
    assert.equal(await js("getComputedStyle(document.querySelector('#egg .shell')).rotate"), '-9deg');
    await shot('02-baby');
    advance(WIFI_GUIDANCE.visibleMs);
    await expect('');

    paths(true, true);
    paths(false, true);
    advance(WIFI_GUIDANCE.offlineMs);
    paths(false);
    advance(WIFI_GUIDANCE.handoffMs - 1);
    await expect('');
    paths(true);
    advance(WIFI_GUIDANCE.handoffMs);
    await expect('');

    outage();
    advance(WIFI_GUIDANCE.offlineMs - 1);
    assert.equal(quiet.apply({ kind: 'start', minutes: 1 }).ok, true);
    refreshBabyPresentation(win);
    assert.equal(quiet.apply({ kind: 'end' }).ok, true);
    refreshBabyPresentation(win);
    advance(WIFI_GUIDANCE.offlineMs);
    await expect('');
    await shot('03-quiet-no-replay');

    paths(true, true);
    assert.equal(quiet.apply({ kind: 'start', minutes: 1 }).ok, true);
    refreshBabyPresentation(win);
    paths(false, true);
    assert.equal(quiet.apply({ kind: 'end' }).ok, true);
    refreshBabyPresentation(win);
    paths(false);
    advance(WIFI_GUIDANCE.offlineMs);
    await expect('');

    outage();
    advance(WIFI_GUIDANCE.offlineMs - 1);
    powerMonitor.emit('lock-screen');
    assert.equal(observer, undefined);
    advance(WIFI_GUIDANCE.offlineMs);
    await expect('');
    powerMonitor.emit('unlock-screen');
    paths(false);
    advance(WIFI_GUIDANCE.offlineMs);
    await expect('');
    await shot('04-unlock-no-replay');

    const expectRetryCancellation = (stopEvent: 'lock-screen' | 'suspend', resumeEvent: 'unlock-screen' | 'resume') => {
      const before = starts;
      failMonitor!();
      assert.equal(timers.size, 1);
      powerMonitor.emit(stopEvent);
      assert.equal(observer, undefined);
      advance(WIFI_MONITOR_RETRY_MS);
      assert.equal(starts, before);
      powerMonitor.emit(resumeEvent);
      assert.equal(starts, before + 1, 'resume starts a fresh baseline, never the canceled retry');
    };
    expectRetryCancellation('lock-screen', 'unlock-screen');
    expectRetryCancellation('suspend', 'resume');

    outage();
    powerMonitor.emit('suspend');
    assert.equal(observer, undefined);
    powerMonitor.emit('resume');
    paths(false);
    advance(WIFI_GUIDANCE.offlineMs);
    await expect('');

    await motion('reduce');
    growth = 'child';
    refreshBabyPresentation(win);
    outage();
    advance(WIFI_GUIDANCE.offlineMs);
    await expect(text);
    assert.equal(await js("document.querySelector('#egg').dataset.growth"), 'child');
    assert.equal(await js("getComputedStyle(document.querySelector('#egg .shell')).rotate"), 'none');
    await shot('05-child-reduced-motion');
    win.webContents.debugger.detach();
    paths(false, true);
    await expect('');

    placeBabyAfterHatch(win, { x: -20, y: -34 });
    refreshBabyPresentation(win);
    await settle();
    outage();
    advance(WIFI_GUIDANCE.offlineMs);
    await expect(text);
    const bubbleFits = () => js(`(() => {
      const notice = document.querySelector('#wifi-notice');
      const box = notice.getBoundingClientRect();
      return box.left >= 8 && box.right <= innerWidth - 8 && box.top >= 8 && box.bottom <= innerHeight - 8;
    })()`);
    assert.equal(await bubbleFits(), true);
    assert.equal(await js("document.querySelector('#wifi-notice').hasAttribute('data-below')"), true);
    await shot('06-screen-edge');
    placeBabyAfterHatch(win, { x: 160, y: 100 });
    refreshBabyPresentation(win);
    await settle();
    const initialPosition = await js("document.querySelector('#wifi-notice').getBoundingClientRect().left");
    await js(`(() => {
      const egg = document.querySelector('#egg');
      const from = new DOMMatrix(getComputedStyle(egg).transform);
      window.testWifiMotion = egg.animate([{ transform: from.toString() },
        { transform: from.translate(48, 0).toString() }], { duration: 1000 });
      window.testWifiMotion.pause();
      window.testWifiMotion.currentTime = 400;
    })()`);
    await settle();
    assert.equal(await js(`(() => {
      const notice = document.querySelector('#wifi-notice').getBoundingClientRect();
      const body = document.querySelector('#egg .shell').getBoundingClientRect();
      return notice.left > ${initialPosition} + 1 &&
        Math.abs((notice.left + notice.width / 2) - (body.left + body.width / 2)) < 4;
    })()`), true, 'the notice follows the painted body before its transition finishes');
    await shot('07-following-mid-motion');
    await js('window.testWifiMotion.cancel()');
    placeBabyAfterHatch(win, { x: 334, y: 208 });
    refreshBabyPresentation(win);
    await settle();
    assert.equal(await bubbleFits(), true);
    assert.equal(await js("document.querySelector('#wifi-notice').hasAttribute('data-below')"), false);
    await shot('08-followed-to-opposite-edge');
    await win.loadFile(path.join(__dirname, '../src/renderer/index.html'));
    await js('window.babyLife.read()');
    advance(WIFI_GUIDANCE.visibleMs);
    await expect('');
    outage();
    assert.equal(timers.size, 1);
    const staleObserver = observer!;
    const staleFailure = failMonitor!;
    const beforeRetry = starts;
    staleFailure();
    staleFailure();
    advance(WIFI_MONITOR_RETRY_MS - 1);
    assert.equal(starts, beforeRetry);
    advance(1);
    assert.equal(starts, beforeRetry + 1);
    staleObserver({ wifiLink: true, wifi: true, other: true });
    staleFailure();
    paths(false);
    advance(WIFI_GUIDANCE.offlineMs);
    await expect('');
    failMonitor!();
    advance(WIFI_MONITOR_RETRY_MS * 2);
    assert.equal(starts, beforeRetry + 1, 'a second failure cannot start another retry');
    assert.equal(timers.size, 0);

    win.destroy();
    const quittingWindow = await createWindow();
    try {
      const beforeQuit = starts;
      failMonitor!();
      assert.equal(timers.size, 1);
      app.emit('before-quit');
      advance(WIFI_MONITOR_RETRY_MS);
      assert.equal(starts, beforeQuit);
      assert.equal(observer, undefined);
    } finally { quittingWindow.destroy(); }
  } finally {
    if (!win.isDestroyed()) win.destroy();
    baby.close();
    lifecycle.close();
  }
  assert.equal(observer, undefined);
  assert.equal(stops, starts);
  assert.equal(timers.size, 0);
  console.log('PASS: hidden Electron renderer, synthetic Wi-Fi notice/suppression, focus, reduced motion and cleanup');
  clearTimeout(timeout);
  app.quit();
}).catch(error => { console.error(error); app.exit(1); });
