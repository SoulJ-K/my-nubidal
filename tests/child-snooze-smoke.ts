import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { app, BrowserWindow, Menu, Notification, powerMonitor, screen } from 'electron';
import { FollowupService } from '../src/assistant/followup';
import { startJarvis } from '../src/main/app';
import { GROWTH_SCENES } from '../src/pet/growth';
import { hatchScenes } from '../src/pet/lifecycle';
import { BabyLifeRepository } from '../src/storage/baby-life-repository';
import { FollowupRepository } from '../src/storage/followup-repository';
import { GrowthRepository } from '../src/storage/growth-repository';
import { LifecycleRepository } from '../src/storage/lifecycle-repository';
import { petDatabasePath } from '../src/storage/pet-repository';
import { ScheduleRepository } from '../src/storage/schedule-repository';

const requestedMode = process.argv.slice(2).find(argument =>
  ['cursor', 'bottom', 'interrupt', 'native', 'identity', 'baby', 'adult', 'restart'].includes(argument));
const mode = requestedMode ?? 'cursor';
const captureSequence = requestedMode === 'cursor' || requestedMode === 'bottom';
const captureId = requestedMode ? process.env.JARVIS_SNOOZE_CAPTURE_ID ?? 'default' : String(process.pid);
assert.match(captureId, /^[a-z0-9-]+$/);
const output = path.resolve('.local/child-snooze', mode, captureId);
mkdirSync(output, { recursive: true });
const frames = path.join(output, 'frames');
mkdirSync(frames, { recursive: true });
const profileRecord = path.resolve('.local/child-snooze/cursor/fixture-path.txt');
const parent = tmpdir();
const directory = mode === 'restart' ? readFileSync(profileRecord, 'utf8') : mkdtempSync(path.join(parent, 'jarvis-snooze-fixture-'));
assert.equal(path.dirname(directory), path.resolve(parent));
assert.equal(path.dirname(realpathSync(directory)), realpathSync(parent));
assert.match(path.basename(directory), /^jarvis-snooze-fixture-[\w-]+$/);
if (requestedMode === 'cursor') writeFileSync(profileRecord, directory);
app.setPath('userData', directory);
app.setPath('sessionData', directory);
if (requestedMode !== 'cursor') app.on('quit', () => rmSync(directory, { recursive: true, force: true }));
// The automatic fixture does not need Electron's fallback menu or its Hide accelerator.
if (!requestedMode) Menu.setApplicationMenu(null);
Notification.isSupported = () => false;
const realNow = Date.now;
const day = 86_400_000;
let offset = 0;
Date.now = () => realNow() + offset;
const now = () => Date.now();
const first = { kind: 'reminder' as const, id: 'paper-a' };
const other = { kind: 'reminder' as const, id: 'paper-b' };
const third = { kind: 'reminder' as const, id: 'paper-c' };
const title = '시험 종이접기';
if (mode === 'restart') offset += 12 * 60_000;

if (mode !== 'restart') {
  offset = -40 * day;
  const life = new LifecycleRepository(directory, { namePolicy: { trim: true, maxCodePoints: 20 }, developmentTrigger: true });
  let egg = life.apply(0, { type: 'prepare' });
  for (const scene of hatchScenes) egg = life.apply(egg.revision, { type: 'witness', scene });
  life.apply(egg.revision, { type: 'name', name: '시험펫' });
  life.close();
  const baby = new BabyLifeRepository(directory);
  baby.apply({ type: 'tick' });
  baby.setHome({ x: 580, y: 450 });
  baby.close();
  offset = (mode === 'adult' ? -15 : -2) * day;
  const growth = new GrowthRepository(directory);
  if (mode !== 'baby') {
    assert.ok(growth.prepareIfReady()?.readyAtMs);
    for (const scene of GROWTH_SCENES) growth.witness(scene);
    assert.equal(growth.read()?.stage, 'child');
    growth.setProposals(false);
  }
  offset = 0;
  if (mode === 'adult') {
    assert.ok(growth.inviteAdult());
    assert.equal(growth.becomeAdult().stage, 'adult');
  }
  growth.close();
  const db = new DatabaseSync(petDatabasePath(directory));
  const snapshot = JSON.parse(String(db.prepare('SELECT snapshot FROM baby_life WHERE singleton=1').get()!.snapshot));
  snapshot.attentionPreference = mode === 'bottom' ? 'bottom' : 'cursor';
  snapshot.observedAtMs = now();
  db.prepare('UPDATE baby_life SET snapshot=? WHERE singleton=1').run(JSON.stringify(snapshot));
  db.close();
  const schedules = new ScheduleRepository(directory);
  const results = new FollowupService(new FollowupRepository(directory), now);
  const dueAt = Math.floor(now() / 60_000) * 60_000 - 180_000;
  for (const key of [first, other, third]) {
    schedules.insert({ ...key, content: title, dueAt, localDateTime: new Date(dueAt).toISOString().slice(0, 16).replace('T', ' '),
      timeZone: 'UTC', utcOffsetMinutes: 0 }, dueAt - 60_000);
    schedules.due(key.id, 'on-time');
    schedules.delivery(key.id, 'shown');
    schedules.displayed(key.id);
    results.register({ ...key, title, dueAt });
    if (key !== first) {
      // The fixture opens these separate result cards at the intended points in the test.
      const store = new FollowupRepository(directory);
      store.save({ ...store.get(key)!, cardAt: null });
      store.close();
    }
  }
  results.dispose();
  schedules.close();
}

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(predicate: () => Promise<boolean> | boolean, label: string, limit = 5000) {
  const start = performance.now();
  while (performance.now() - start < limit) {
    if (await predicate()) return;
    await pause(18);
  }
  throw new Error(label);
}
const windows = () => BrowserWindow.getAllWindows().filter(win => !win.isDestroyed());
const copies = () => windows().filter(win => win.webContents.getURL().endsWith('#child-snooze-copy'));
const red = 'rgb(219, 87, 77)';
const nativeWindowPath = requestedMode && process.env.JARVIS_SNOOZE_NATIVE_WINDOW;
const windowState = nativeWindowPath ? (require(nativeWindowPath) as {
  windowState: (handle: Buffer) => { ignoresMouse: boolean; visible: boolean };
}).windowState : undefined;
setTimeout(() => app.exit(2), 100_000).unref();
type Appearance = { width: number; height: number; color: string; line: string; face: string; eyeOffset: number };
const visual = (win: BrowserWindow, selector: string) => win.webContents.executeJavaScript(`(() => {
  const body = document.querySelector(${JSON.stringify(selector)});
  if (!body) return null;
  const bounds = body.getBoundingClientRect();
  const style = getComputedStyle(body);
  const face = Array.from(body.querySelectorAll('.child-eyes > g'))
    .find(g => getComputedStyle(g).display !== 'none' && g.getBoundingClientRect().width > 0);
  const eyes = face?.getBoundingClientRect();
  return {width: bounds.width, height: bounds.height, color: style.backgroundColor, line: style.borderTopColor,
    face: face?.getAttribute('class'), eyeOffset: eyes ? eyes.x + eyes.width / 2 - bounds.x - bounds.width / 2 : null};
})()`) as Promise<Appearance | null>;
const active = (pet: BrowserWindow) => visual(pet, '#snooze-body');
const assertLook = (value: Appearance | null, scale: number) =>
  assert.deepEqual(value, { width: 64 * scale, height: 56 * scale, color: red, line: 'rgb(152, 54, 51)', face: 'face-quiet', eyeOffset: 0 });
const record = (key: typeof first) => {
  const store = new FollowupRepository(directory);
  try { return store.get(key)!; } finally { store.close(); }
};
const openCard = (key: typeof first) => {
  const store = new FollowupRepository(directory);
  try { store.save({ ...store.get(key)!, cardAt: now() }); } finally { store.close(); }
};

startJarvis({ notifySchedule: (_item, report) => report('shown'), onReady: async pet => {
  const start = performance.now();
  const lifecycle: string[] = [];
  const note = (event: string) => lifecycle.push(`${Math.round(performance.now() - start)}ms ${event}`);
  const appVisibility = () => process.platform === 'darwin' ? ` appHidden=${app.isHidden()}` : '';
  const traceHide = (target: 'app' | 'pet', hide: () => void) => () => {
    note(`${target}.hide() ${new Error().stack ?? ''}`);
    hide();
  };
  pet.hide = traceHide('pet', pet.hide.bind(pet));
  if (process.platform === 'darwin') {
    app.hide = traceHide('app', app.hide.bind(app));
    powerMonitor.on('user-did-resign-active', () => note('user-did-resign-active'));
    powerMonitor.on('user-did-become-active', () => note('user-did-become-active'));
  }
  app.on('second-instance', () => note('second-instance'));
  powerMonitor.on('lock-screen', () => note('lock-screen'));
  powerMonitor.on('unlock-screen', () => note('unlock-screen'));
  powerMonitor.on('suspend', () => note('suspend'));
  powerMonitor.on('resume', () => note('resume'));
  screen.on('display-added', () => note('display-added'));
  screen.on('display-removed', () => note('display-removed'));
  screen.on('display-metrics-changed', () => note('display-metrics-changed'));
  pet.prependListener('hide', () => note('pet hide' + appVisibility()));
  pet.on('blur', () => note('pet blur' + appVisibility()));
  pet.on('minimize', () => note('pet minimize'));
  pet.on('closed', () => note('pet closed'));
  pet.webContents.on('render-process-gone', (_event, details) => note(`pet renderer ${details.reason}`));
  try {
    if (!requestedMode) assert.equal(Menu.getApplicationMenu(), null);
    const card = windows().find(win => win.webContents.getURL().endsWith('/result-card.html'))!;
    assert.ok(card, 'real result card');
    card.on('blur', () => note('card blur' + appVisibility()));
    assert.equal(pet.isVisible(), true);
    await waitFor(async () => await pet.webContents.executeJavaScript("Boolean(document.querySelector('#egg').dataset.life)"), 'pet painted');
    await pause(350);
    const original = pet.getBounds();
    const base = await visual(pet, '#egg .shell');
    assert.equal(base?.width, 64);
    assert.equal(base?.height, 56);
    const area = screen.getDisplayMatching(original).workArea;
    let nextFrame = 0;
    const capture = async (name: string, group = [pet]) => {
      const positions = await Promise.all(group.map(async (win, index) => {
        assert.ok(win.isVisible());
        const png = await win.webContents.capturePage();
        assert.equal(png.isEmpty(), false);
        const file = name + '-' + index + '.png';
        writeFileSync(path.join(frames, file), png.toPNG());
        return { file, ...win.getBounds() };
      }));
      writeFileSync(path.join(frames, name + '.json'), JSON.stringify({ area, positions }));
    };
    const frame = () => capture(String(nextFrame++).padStart(4, '0'), [pet, ...copies().sort((a, b) => a.id - b.id)]);

    const click = async (selector: string) => {
      await waitFor(async () => card.isVisible() && await card.webContents.executeJavaScript(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el || el.disabled) return false;
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      })()`), 'card control: ' + selector);
      await pause(65);
      const point = await card.webContents.executeJavaScript(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        el.addEventListener('click', event => window.__snoozeTrusted = event.isTrusted, {once:true});
        const r = el.getBoundingClientRect();
        return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
      })()`);
      card.webContents.sendInputEvent({ type: 'mouseMove', ...point });
      card.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...point });
      card.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...point });
      await waitFor(() => card.webContents.executeJavaScript('window.__snoozeTrusted === true'), 'trusted click: ' + selector);
      await card.webContents.executeJavaScript('window.__snoozeTrusted = false');
    };
    const defer = async (key: typeof first, round: number) => {
      await waitFor(async () => card.isVisible() && await card.webContents.executeJavaScript(
        `document.body.dataset.round === '${round}' && document.querySelector('#card-title').textContent === '${title}'`), 'expected card round');
      await click('#later');
      assert.equal(record(key).notYetCount, round, 'opening the options is not a snooze');
      const before = performance.now();
      await click('[data-minutes="5"]');
      await waitFor(() => record(key).notYetCount === round + 1, 'durable explicit snooze');
      return before;
    };
    const normal = async () => {
      await waitFor(async () => !(await active(pet)), 'pet restored', 1000);
      assert.equal(copies().length, 0);
      assert.deepEqual(pet.getBounds(), original);
      const restored = await visual(pet, '#egg .shell');
      assert.equal(restored?.color, base?.color);
      assert.equal(restored?.line, base?.line);
    };
    const verifyIdentityAndDone = async () => {
      const originalCount = record(first).notYetCount;
      openCard(other);
      await defer(other, 0);
      await waitFor(async () => Boolean(await active(pet)), 'other reminder');
      assertLook(await active(pet), 5.5);
      assert.equal(copies().length, 0);
      assert.equal(record(first).notYetCount, originalCount);
      assert.equal(record(other).notYetCount, 1);
      await waitFor(async () => !(await active(pet)), 'other restored', 5800);
      await normal();
      console.log('IDENTITY: separate reminders sharing exactly the same title have independent counts');

      openCard(third);
      await defer(third, 0);
      await waitFor(async () => Boolean(await active(pet)), 'third reminder');
      openCard(third);
      await click('#done');
      assert.equal(record(third).status, 'done');
      await normal();
      console.log('DONE: return before natural expiry and no leftover windows');
    };
    if (mode === 'restart') {
      assert.ok(record(first).notYetCount >= 2);
      await pause(1200);
      await normal();
      console.log('RESTART: persisted postponement, zero effects');
      return;
    }

    if (mode === 'native') {
      pet.webContents.debugger.attach('1.3');
      await pet.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
      });
      await waitFor(() => pet.webContents.executeJavaScript("matchMedia('(prefers-reduced-motion: reduce)').matches"), 'reduce motion');
    }
    await capture('normal');
    const before = await defer(first, 0);
    if (mode === 'baby' || mode === 'adult') {
      await pause(700);
      assert.equal(await active(pet), null);
      assert.equal(await pet.webContents.executeJavaScript("document.querySelector('#egg').dataset.attention"), mode === 'baby' ? '1' : '0');
      assert.equal(copies().length, 0);
      console.log(`STAGE: ${mode} retained its existing attention level`);
      return;
    }

    await waitFor(async () => Boolean(await active(pet)), 'first visible effect');
    const started = performance.now();
    assert.ok(started - before < 500);
    assertLook(await active(pet), 5.5);
    if (windowState) assert.deepEqual(windowState(pet.getNativeWindowHandle()), { ignoresMouse: true, visible: true });
    await capture(mode + '-enlarged');
    const samples = [];
    let lastFrame = 0;
    while (await active(pet)) {
      const t = performance.now();
      samples.push(pet.getBounds());
      if (captureSequence && t - lastFrame > 193) { await frame(); lastFrame = t; }
      await pause(25);
    }
    const elapsed = performance.now() - started;
    assert.ok(elapsed >= 4800 && elapsed <= 5200, `first length: ${elapsed}`);
    if (mode === 'native') assert.equal(new Set(samples.map(pos => `${pos.x},${pos.y}`)).size, 1, 'no chasing in reduced motion');
    else assert.ok(new Set(samples.map(pos => pos.x)).size >= 2, 'visible motion');
    if (mode === 'bottom') assert.ok(Math.max(...samples.map(pos => pos.y)) - Math.min(...samples.slice(4).map(pos => pos.y)) >= 25, 'jump arc');
    await normal();
    console.log(`FIRST ${mode}: ${Math.round(elapsed)}ms; 352×308; red; ${samples.length} positions; original bounds and fill restored`);
    if (mode === 'bottom') { await capture('restored'); return; }
    if (mode === 'identity') { await verifyIdentityAndDone(); return; }

    // This test advances only the reminder wall clock. Scene deadlines use the real monotonic clock.
    offset += 300_100;
    const beforeSecond = await defer(first, 1);
    await waitFor(async () => copies().length === 3 && copies().every(copy => copy.isVisible()) && Boolean(await active(pet)), 'four visible pets');
    const second = performance.now();
    assert.ok(second - beforeSecond < 1200);
    const ordered = [pet, ...copies().sort((a, b) => a.id - b.id)];
    for (const [index, win] of ordered.entries()) {
      if (index > 0) {
        win.on('hide', () => note(`copy ${index} hide` + appVisibility()));
        win.on('closed', () => note(`copy ${index} closed` + appVisibility()));
        win.webContents.on('render-process-gone', (_event, details) => note(`copy ${index} renderer ${details.reason}`));
      }
      assertLook(await active(win), 3);
      if (windowState) assert.deepEqual(windowState(win.getNativeWindowHandle()), { ignoresMouse: true, visible: true });
    }
    const corner = (win: BrowserWindow) => {
      const bounds = win.getBounds();
      assert.ok(bounds.x >= area.x && bounds.y >= area.y && bounds.x + bounds.width <= area.x + area.width
        && bounds.y + bounds.height <= area.y + area.height, JSON.stringify({ bounds, area }));
      return (bounds.x < area.x + area.width / 2 ? 0 : 1) + (bounds.y < area.y + area.height / 2 ? 0 : 2);
    };
    const initial = ordered.map(corner);
    assert.deepEqual(initial, [0, 1, 2, 3]);

    if (mode === 'native') {
      const fixed = ordered.map(win => win.getBounds());
      await pause(10_900);
      assert.deepEqual(ordered.map(win => win.getBounds()), fixed, 'no crossing in reduced motion after 10 seconds');
      const prompt = windows().find(win => win.webContents.getURL().endsWith('/prompt.html'))!;
      assert.ok(prompt);
      prompt.showInactive();
      await prompt.webContents.executeJavaScript(`(() => {
        const request = document.querySelector('#request');
        request.value = '30분 조용히';
        request.dispatchEvent(new Event('input', {bubbles: true}));
        document.querySelector('#timer-form').requestSubmit();
      })()`);
      await waitFor(() => prompt.webContents.executeJavaScript("document.querySelector('#result').textContent.includes('조용히')"), 'quiet command through input');
      await normal();
      console.log('NATIVE: all four AppKit windows ignored clicks; reduced motion stopped travel; quiet mode restored the pet');
      return;
    }

    if (mode === 'interrupt') {
      // Electron delivers these production events with the same handlers as on display changes/locking.
      powerMonitor.emit('lock-screen');
      await normal();
      powerMonitor.emit('unlock-screen');
      await pause(300);
      await normal();
      console.log('INTERRUPT: lock cleaned all windows and unlock did not replay');
      openCard(other);
      await defer(other, 0);
      await waitFor(async () => Boolean(await active(pet)), 'second item before display change');
      screen.emit('display-metrics-changed', {}, screen.getDisplayMatching(original), ['workArea']);
      await normal();
      console.log('INTERRUPT: display configuration change restored the pet');
      openCard(third);
      await defer(third, 0);
      await waitFor(async () => Boolean(await active(pet)), 'third item before cancellation');
      openCard(third);
      await click('#cancel');
      assert.equal(record(third).status, 'cancelled');
      await normal();
      console.log('CANCEL: return before natural expiry');
      return;
    }

    await capture('corners-start', ordered);
    const nativeProbe = requestedMode && process.env.JARVIS_SNOOZE_WINDOW_PROBE;
    if (nativeProbe) {
      await waitFor(() => {
        const probe = execFileSync(nativeProbe, [String(process.pid)], { encoding: 'utf8' });
        const rectangles = JSON.parse(probe) as Array<{ X: number; Y: number; Width: number; Height: number }>;
        return ordered.every(win => {
          if (win.isDestroyed()) return false;
          const rect = win.getBounds();
          return rectangles.some(r => r.X === rect.x && r.Y === rect.y && r.Width === rect.width && r.Height === rect.height);
        });
      }, 'WindowServer counted each trial pet as on screen', 1500);
      console.log('NATIVE: macOS WindowServer confirmed all four trial windows on screen');
    }
    const settled = ordered.map(win => win.getBounds());
    let seen = initial;
    let moving = false;
    let halfway = false;
    let nextCorners = initial;
    const swapTimes: number[] = [];
    lastFrame = 0;
    while (await active(pet)) {
      const t = performance.now();
      if (copies().length !== 3) break;
      const samePosition = (index: number, position: number) => {
        const current = ordered[index].getBounds();
        return current.x === settled[position].x && current.y === settled[position].y;
      };
      if (!moving && !seen.every((position, index) => samePosition(index, position))) {
        const swap = swapTimes.length;
        nextCorners = seen.map(position => position ^ (swap % 2 === 0 ? 1 : 2));
        assert.ok(Math.abs(t - second - (swap + 1) * 10_000) < 350, `swap ${swap}: ${t - second}`);
        swapTimes.push(Math.round(t - second));
        moving = true;
        halfway = false;
      }
      if (moving) {
        ordered.forEach(corner);
        const bounds = pet.getBounds();
        const origin = settled[seen[0]], target = settled[nextCorners[0]];
        const fraction = origin.x === target.x ? (bounds.y - origin.y) / (target.y - origin.y)
          : (bounds.x - origin.x) / (target.x - origin.x);
        if (!halfway && fraction > 0.25 && fraction < 0.75) {
          halfway = true;
          await capture('corners-crossing-' + swapTimes.length, ordered);
        }
        if (nextCorners.every((position, index) => samePosition(index, position))) {
          assert.ok(halfway, 'each exchange really traversed the display');
          assert.ok(Math.abs(t - second - swapTimes.length * 10_000 - 750) < 350);
          await capture('corners-swap-' + swapTimes.length, ordered);
          moving = false;
          seen = nextCorners;
        }
      }
      if (captureSequence && t - lastFrame > 193) { await frame(); lastFrame = t; }
      await pause(25);
    }
    assert.equal(swapTimes.length, 5, `exchange scene ended at ${Math.round(performance.now() - second)}ms`);
    const secondElapsed = performance.now() - second;
    assert.ok(secondElapsed >= 59_800 && secondElapsed <= 60_350, `second length: ${secondElapsed}`);
    await normal();
    await capture('restored');
    console.log(`SECOND: ${Math.round(secondElapsed)}ms; 4 × (192×168); swaps at ${swapTimes.join('/')}ms; original bounds and fill restored`);

    await verifyIdentityAndDone();
  } catch (error) {
    console.error(error);
    console.error('SNOOZE_LIFECYCLE', lifecycle);
    try {
      const diagnostics = readFileSync(path.join(directory, 'pet-diagnostics.log'), 'utf8');
      console.error('SNOOZE_DIAGNOSTICS', diagnostics.trim().split('\n').slice(-20).join('\n'));
    } catch { /* Preserve the original failure when no fixture log exists. */ }
    app.exit(1);
    return;
  }
  finally {
    app.quit();
  }
} });
