import assert from 'node:assert/strict';
import { app, BrowserWindow, ipcMain, powerMonitor, screen, type IpcMainInvokeEvent } from 'electron';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { LifecycleRepository } from '../src/storage/lifecycle-repository';
import { BabyLifeRepository } from '../src/storage/baby-life-repository';
import { hatchScenes } from '../src/pet/lifecycle';
import { BABY_STAGE, BABY_TIMING as T, babyApproachDuration, babyBodyInset, babyView, cycle, layoutBabyAt } from '../src/pet/baby-life';
import { loadOrCreateEgg, petDatabasePath } from '../src/storage/pet-repository';
import { createPetWindow } from '../src/main/windows';
const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-baby-smoke-'));
app.setPath('userData', directory);
app.on('window-all-closed', () => {});
app.on('quit', () => {
  // Chromium may still be finishing cache writes during quit. Cleanup failure
  // must stay a reported test warning, never an uncaught native error dialog.
  try { rmSync(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); }
  catch { console.warn('WARN: temporary test directory cleanup incomplete; retained for later cleanup.'); }
});
const timeout = setTimeout(() => app.exit(2), 30000);
const pause = () => new Promise(resolve => setTimeout(resolve, 20));
async function until(check: () => Promise<boolean>) {
  for (let i = 0; i < 100; i++) { if (await check()) return; await pause(); }
  throw new Error('UI_DID_NOT_SETTLE');
}
app.whenReady().then(async () => {
  app.dock?.hide();
  const lifecycle = new LifecycleRepository(directory, { namePolicy: { trim: true, maxCodePoints: 20 }, developmentTrigger: true });
  let state = lifecycle.apply(0, { type: 'prepare' });
  for (const scene of hatchScenes) state = lifecycle.apply(state.revision, { type: 'witness', scene });
  state = lifecycle.apply(state.revision, { type: 'name', name: '별' });
  let now = 0;
  Date.now = () => now;
  powerMonitor.getSystemIdleTime = () => 0;
  const repo = new BabyLifeRepository(directory, () => now);
  repo.apply({ type: 'tick' }); now = T.hungry;
  const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>();
  let trusted: IpcMainInvokeEvent;
  const register = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = (channel, listener) => {
    if (channel.startsWith('baby:')) {
      handlers.set(channel, listener);
      register(channel, (event, ...args) => { trusted = event; return listener(event, ...args); });
    } else register(channel, listener);
  };
  const identity = loadOrCreateEgg(directory);
  let clicks = 0;
  const win = await createPetWindow(identity, false, () => {}, () => ({ ...identity, name: '별' }), repo, () => clicks++);
  win.webContents.setBackgroundThrottling(false);
  const run = (script: string) => win.webContents.executeJavaScript(script);
  await until(() => run('!document.querySelector("#food").hidden'));
  assert.equal(await run('document.querySelector("#life-caption")'), null);
  assert.equal(await run('document.querySelector("#sleep-symbol").hidden'), true);
  const capture = async (name: string) => {
    assert.equal(await run('document.querySelector("#pet-name").textContent'), '별');
    await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    writeFileSync(path.join(tmpdir(), `jarvis-baby-${name}.png`), (await win.webContents.capturePage()).toPNG());
  };
  const attached = () => run(`(() => {
    const body = document.querySelector('#egg').getBoundingClientRect();
    const name = document.querySelector('#pet-name').getBoundingClientRect();
    const orb = document.querySelector('#emotion-orb');
    const expectedNameCenter = Math.max(64, Math.min(innerWidth - 64, body.left + body.width / 2));
    return Math.abs((name.left + name.width / 2) - expectedNameCenter) < 1 &&
      name.left >= 0 && name.right <= innerWidth && name.bottom <= innerHeight &&
      getComputedStyle(document.querySelector('#pet-name')).pointerEvents === 'none' &&
      orb.parentElement.id === 'egg' && getComputedStyle(orb).pointerEvents === 'none';
  })()`);
  assert.equal(await attached(), true, 'name and orb follow the initial body');
  assert.deepEqual(await run(`(() => {
    const box = document.querySelector('#egg').getBoundingClientRect();
    const shell = document.querySelector('#egg .shell').getBoundingClientRect();
    return { x: shell.left - box.left, y: shell.top - box.top, width: shell.width, height: shell.height };
  })()`), babyBodyInset(0), 'the painted body matches the geometry main uses for edges, cards and food');
  const originalPosition = win.getPosition();
  assert.deepEqual(win.getSize(), [BABY_STAGE.width, BABY_STAGE.height]);
  // The proposal and snooze subscriptions only receive display cues from the main process.
  assert.deepEqual(await run('Object.keys(window.babyLife).sort()'), [
    'feed', 'morningPainted', 'onDirection', 'onMorning', 'onProposal', 'onSaveFailed', 'onSnooze',
    'onWifiNotice', 'read', 'setReducedMotion', 'subscribe',
  ]);
  const view = await run('window.babyLife.read()');
  const event = trusted!;
  for (const channel of ['baby:read', 'baby:feed']) {
    assert.throws(() => handlers.get(channel)!({ ...event, sender: {} } as IpcMainInvokeEvent), /REQUEST_DENIED/);
    assert.throws(() => handlers.get(channel)!({ ...event, senderFrame: { url: event.senderFrame!.url } } as IpcMainInvokeEvent), /REQUEST_DENIED/);
  }
  assert.throws(() => handlers.get('baby:read')!(event, 'extra'), /REQUEST_DENIED/);
  for (const args of [[view.offerId, NaN, 100], [view.offerId, -1, -1], [1, 90, 125], [view.offerId, 90, 125, 'extra']]) {
    assert.throws(() => handlers.get('baby:feed')!(event, ...args), /REQUEST_DENIED/);
  }
  const foreign = new BrowserWindow({ show: false, webPreferences: { preload: path.join(__dirname, '../src/preload/index.js'), contextIsolation: true, sandbox: true } });
  await foreign.loadFile(path.join(__dirname, '../src/renderer/index.html'));
  assert.equal(await foreign.webContents.executeJavaScript('window.babyLife.read().then(()=>false,()=>true)'), true);
  foreign.destroy();
  const db = new DatabaseSync(petDatabasePath(directory));
  const count = (kind: string) => db.prepare('SELECT COUNT(*) AS n FROM baby_experience WHERE kind=?').get(kind)!.n;
  const foodCenter = () => run(`(() => { const box = document.querySelector('#food').getBoundingClientRect();
    return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) }; })()`);
  const mouse = (type: 'mouseDown' | 'mouseMove' | 'mouseUp', x: number, y: number) => win.webContents.sendInputEvent({ type, x, y, button: 'left', clickCount: 1 });
  // Actual Chromium pointer capture, without moving the system cursor or focusing apps.
  let foodPoint = await foodCenter();
  mouse('mouseDown', foodPoint.x, foodPoint.y); await pause(); mouse('mouseMove', 425, 305); mouse('mouseUp', 425, 305);
  await pause(); assert.equal(count('food_offered'), 0);
  foodPoint = await foodCenter();
  mouse('mouseDown', foodPoint.x, foodPoint.y); await pause();
  await run('window.dispatchEvent(new Event("blur"))');
  mouse('mouseUp', 116, 146); await pause(); assert.equal(count('food_offered'), 0);
  db.exec("CREATE TRIGGER fail_baby BEFORE UPDATE ON baby_life BEGIN SELECT RAISE(ABORT,'test'); END");
  await run('document.querySelector("#food").click()');
  await until(() => run('document.querySelector("#save-status").textContent.includes("저장하지 못")'));
  assert.equal(count('food_offered'), 0);
  await capture('save-failure');
  db.exec('DROP TRIGGER fail_baby');
  foodPoint = await foodCenter();
  mouse('mouseDown', foodPoint.x, foodPoint.y); await pause(); mouse('mouseMove', 220, 190); await pause(); mouse('mouseUp', 220, 190);
  await until(() => run('document.querySelector("#egg").dataset.life === "approaching"'));
  assert.equal(await run('document.querySelector("#sleep-symbol").hidden'), true);
  assert.equal(count('food_offered'), 1);
  assert.deepEqual(win.getPosition(), originalPosition);
  await run(`window.babyLife.feed(${JSON.stringify(view.offerId)}, 116, 146)`);
  assert.equal(count('food_offered'), 1);
  const approachMs = babyApproachDuration({ x: BABY_STAGE.startX, y: BABY_STAGE.startY }, 220, 190);
  assert.equal(await run('getComputedStyle(document.querySelector(".shadow")).transitionDuration === getComputedStyle(document.querySelector("#egg")).transitionDuration'), true);
  await new Promise(resolve => setTimeout(resolve, 350));
  assert.equal(await attached(), true, 'name follows the body during movement');
  now += approachMs;
  await run('window.babyLife.read().then(s => { window.testBabyState=s; })');
  await until(() => run('document.querySelector("#egg").dataset.life === "eating"'));
  await new Promise(resolve => setTimeout(resolve, approachMs + 100));
  assert.equal(await run(`(() => {
    const body = document.querySelector('#egg').getBoundingClientRect();
    const bite = document.querySelector('#food span').getBoundingClientRect();
    return Math.abs(body.left - 154) < 1 && Math.abs(body.top - 112) < 1 &&
      bite.left <= body.left + 61 && bite.left >= body.left + 49 &&
      Math.abs(bite.top + bite.height / 2 - (body.top + 78)) < 4;
  })()`), true, 'food reaches the lower body after the approach');
  assert.equal(await run('getComputedStyle(document.querySelector("#egg .shell"), "::after").content'), 'none', 'eating does not restore a mouth drawing');
  assert.equal(await run('document.querySelector("#sleep-symbol").hidden'), true);
  assert.equal(await attached(), true, 'name stays with the body at the meal');
  await capture('eating');
  await new Promise<void>(resolve => { win.webContents.once('did-finish-load', () => resolve()); win.reload(); });
  await until(() => run('document.querySelector("#egg").dataset.life === "eating"'));
  now = T.hungry + approachMs + T.chew;
  await until(() => run('document.querySelector("#egg").dataset.life === "resting"'));
  assert.equal(count('meal_finished'), 1);
  assert.deepEqual(await run('window.babyLife.read().then(s => s.position)'), { x: 154, y: 112 });
  now = T.awake;
  await until(() => run('document.querySelector("#egg").dataset.life === "sleeping"'));
  assert.equal(await run('document.querySelector("#sleep-symbol").hidden'), false);
  assert.equal(await run('document.querySelector("#sleep-symbol").getAttribute("aria-hidden")'), 'true');
  assert.equal(await run('getComputedStyle(document.querySelector("#sleep-symbol")).pointerEvents'), 'none');
  assert.equal(await run(`(() => {
    const body = document.querySelector('#egg').getBoundingClientRect();
    const symbol = document.querySelector('#sleep-symbol').getBoundingClientRect();
    return Math.abs(symbol.left - body.left - 83) < 1 && Math.abs(symbol.top - body.top - 18) < 1 &&
      document.elementFromPoint(symbol.left + 2, symbol.top + 2)?.id !== 'sleep-symbol';
  })()`), true, 'sleep symbol follows the body after feeding');
  assert.equal(await run('document.querySelector("#egg").getAttribute("aria-label").includes("자고 있습니다")'), true);
  const originalCursor = screen.getCursorScreenPoint;
  screen.getCursorScreenPoint = () => ({ x: 100, y: 100 });
  await run('(async()=>{ window.petWindow.beginDrag(); await window.petWindow.endDrag(); })()');
  screen.getCursorScreenPoint = originalCursor;
  assert.equal(count('sleep_touch'), 1); assert.equal(clicks, 1);
  assert.equal(babyView(repo.read()!).behavior, 'sleeping');
  assert.equal(await run('document.documentElement.scrollWidth <= innerWidth'), true);
  assert.equal(await attached(), true, 'name stays with the sleeping body');
  await capture('sleeping');
  await new Promise<void>(resolve => { win.webContents.once('did-finish-load', () => resolve()); win.reload(); });
  await until(() => run('document.querySelector("#egg").dataset.life === "sleeping"'));
  assert.equal(await run('document.querySelector("#sleep-symbol").hidden'), false, 'saved sleep is visible after page reload');
  assert.equal(count('sleep_touch'), 1, 'page reload cannot create care');
  const refresh = () => run('window.babyLife.read()');
  // Distress is retained through sleep. Wake plays once before a new meal, and
  // the existing distance expression returns after that meal completes.
  for (let i = 1; i <= 3; i++) { now = T.awake + i * 1000; repo.apply({ type: 'touch' }); }
  now = cycle;
  const awake = await refresh();
  await until(() => run('document.querySelector("#egg").dataset.waking === "true"'));
  assert.equal(await run('document.querySelector("#sleep-symbol").hidden'), true, 'zZ ends with actual sleep');
  assert.equal(await run('getComputedStyle(document.querySelector("#egg")).animationName'), 'baby-wake-body');
  assert.equal(await run('document.querySelector("#egg").getAttribute("aria-label").includes("깨어나고")'), true);
  await capture('waking');
  assert.equal(count('sleep_completed'), 1);
  await refresh(); await refresh();
  assert.equal(await run('document.querySelector("#egg").getAnimations().filter(a => a.animationName === "baby-wake-body").length'), 1,
    'repeated reads do not schedule another wake');
  assert.equal(awake.offerId, null, 'the earlier meal still delays hunger');
  now += approachMs + T.chew;
  const newOffer = await refresh();
  assert.ok(newOffer.offerId);
  await run(`window.babyLife.feed(${JSON.stringify(newOffer.offerId)}, 220, 190)`);
  assert.equal(await run('document.querySelector("#egg").dataset.waking'), 'true');
  assert.equal(await run('document.querySelector(".shadow").dataset.approaching'), 'false', 'meal waits for wake presentation');
  await until(() => run('document.querySelector("#egg").dataset.waking === "false"'));
  assert.equal(await run('document.querySelector("#egg").dataset.life'), 'approaching');
  assert.equal(await run('document.querySelector(".shadow").dataset.approaching'), 'true');
  assert.equal(await attached(), true, 'name and orb remain attached during wake and approach');
  now += babyApproachDuration({ x: 154, y: 112 }, 220, 190) + T.chew;
  await refresh();
  await until(() => run('document.querySelector("#egg").dataset.social === "away"'));
  await new Promise<void>(resolve => { win.webContents.once('did-finish-load', () => resolve()); win.reload(); });
  await until(() => run('document.querySelector("#egg").dataset.life === "resting"'));
  assert.equal(await run('document.querySelector("#egg").dataset.waking'), 'false', 'reload after sleep completion cannot replay wake');
  assert.equal(count('sleep_completed'), 1, 'reload cannot duplicate sleep history');
  // Isolated local clock/visibility only: never change the OS clock, lock or cursor.
  const at = (hour: number, minute = 10) => new Date(2026, 8, 26, hour, minute).getTime();
  const socialCount = () => db.prepare('SELECT COUNT(*) AS n FROM baby_social_experience').get()!.n;
  now = at(20);
  win.isVisible = () => true;
  const savedSocial = socialCount();
  await refresh();
  await until(() => run('document.querySelector("#egg").dataset.reunion === "true"'));
  assert.equal(await run('document.querySelector("#sleep-symbol").hidden'), true);
  assert.equal(await run('document.querySelector("#egg").dataset.dayPeriod'), 'night');
  await capture('night-return');
  await new Promise<void>(resolve => { win.webContents.once('did-finish-load', () => resolve()); win.reload(); });
  now += 4000; await refresh();
  await until(() => run('document.querySelector("#egg").dataset.reunion === "false"'));
  await new Promise(resolve => setTimeout(resolve, 1100));
  assert.equal(socialCount(), savedSocial, 'night ticks and return never invent user care or solo play');
  powerMonitor.emit('lock-screen'); now += 60 * 60_000;
  await refresh();
  assert.equal(await run('document.querySelector("#egg").dataset.reunion'), 'false');
  powerMonitor.emit('resume'); await refresh(); // Still locked after a resume event.
  assert.equal(await run('document.querySelector("#egg").dataset.reunion'), 'false');
  powerMonitor.emit('unlock-screen'); await refresh();
  await until(() => run('document.querySelector("#egg").dataset.reunion === "true"'));
  now += 4000; await refresh();
  now = at(23); await refresh();
  await until(() => run('document.querySelector("#egg").dataset.reunion === "true"'));
  assert.equal(await run('document.querySelector("#egg").dataset.life'), 'drowsy');
  assert.equal(await run('document.querySelector("#sleep-symbol").hidden'), true);
  await capture('late-night-return');
  now += 4000; await refresh();
  await until(() => run('document.querySelector("#egg").dataset.reunion === "false"'));
  assert.equal(await run('document.querySelector("#egg").getAttribute("aria-label").includes("졸려 꾸벅이고 있습니다")'), true);
  now = at(23, 45); await refresh();
  await until(() => run('document.querySelector("#egg").dataset.life === "sleeping"'));
  assert.equal(await run('document.querySelector("#sleep-symbol").hidden'), false);
  assert.equal(await run('document.querySelector("#egg").dataset.reunion'), 'false');
  win.webContents.debugger.attach('1.3');
  await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  assert.equal(await run('getComputedStyle(document.querySelector("#sleep-symbol")).animationName'), 'none');
  now = at(31); await refresh();
  await until(() => run('document.querySelector("#egg").dataset.dayPeriod === "day"'));
  assert.equal(await run('document.querySelector("#egg").dataset.life'), 'resting');
  assert.equal(await run('document.querySelector("#sleep-symbol").hidden'), true, 'zZ disappears after waking');
  assert.equal(await run('document.querySelector("#egg").dataset.waking'), 'false', 'reduced motion skips the wake movement');
  assert.equal(await run('getComputedStyle(document.querySelector(".shell")).animationName'), 'none');
  win.webContents.debugger.detach();
  await capture('morning-return');
  // Exercise presentation precedence without altering the temporary pet's
  // stored life or creating a synthetic relationship experience.
  win.isVisible = () => false;
  const beforeVisualOnly = socialCount();
  const visualBase = await refresh();
  const visualSleep = { ...visualBase, revision: visualBase.revision + 100,
    behavior: 'sleeping', offerId: null, meal: null, reunion: false,
    social: { ...visualBase.social, motion: 'still', accepting: true, orb: { ...visualBase.social.orb, expression: 'quiet' } } };
  win.webContents.send('baby:state', visualSleep);
  await until(() => run('document.querySelector("#egg").dataset.life === "sleeping"'));
  win.webContents.send('baby:state', { ...visualSleep, revision: visualSleep.revision + 1,
    behavior: 'resting', reunion: true });
  await until(() => run('document.querySelector("#egg").dataset.waking === "true"'));
  assert.equal(await run('document.querySelector("#egg").dataset.reunion'), 'false', 'wake precedes return motion');
  await until(() => run('document.querySelector("#egg").dataset.waking === "false"'));
  assert.equal(await run('document.querySelector("#egg").dataset.reunion'), 'true', 'return follows wake');
  assert.equal(await run('getComputedStyle(document.querySelector(".shell")).animationName'), 'baby-joy');
  assert.equal(socialCount(), beforeVisualOnly, 'presentation-only wake and return do not create experience');
  let visualRevision = visualSleep.revision + 2;
  for (const level of [0,1,2] as const) for (const x of [0, BABY_STAGE.width]) for (const y of [0, BABY_STAGE.height]) {
    const position = layoutBabyAt({ x, y }, { x: 0, y: 0, width: BABY_STAGE.width, height: BABY_STAGE.height },level).position;
    await run(`document.querySelector('#pet-name').textContent = '아주긴이름으로가장자리확인';`);
    // Exercise the real renderer layout, not manual CSS offsets that bypass it.
    win.webContents.send('baby:state', { ...visualSleep, revision: ++visualRevision,
      behavior: 'resting', reunion: false, position, attention:{...visualSleep.attention,level} });
    await until(() => run(`Math.abs(document.querySelector('#egg').getBoundingClientRect().left - ${position.x}) < 1`));
    const settled=await run(`(() => {const b=document.querySelector('#egg').getBoundingClientRect();return {x:b.x,y:b.y};})()`);
    await new Promise(resolve=>setTimeout(resolve,160));
    const after=await run(`(() => {const b=document.querySelector('#egg').getBoundingClientRect();return {x:b.x,y:b.y};})()`);
    assert.deepEqual(after,settled,'edge placement must not slide after release');
    assert.equal(await attached(), true, 'long name follows the body while clamping inside each corner');
    assert.equal(await run(`(() => {
      const a=document.querySelector('#pet-name').getBoundingClientRect();
      const b=document.querySelector('#emotion-orb').getBoundingClientRect();
      return a.right<=b.left || b.right<=a.left || a.bottom<=b.top || b.bottom<=a.top;
    })()`),true,'name and orb must never overlap at a corner');
    assert.equal(await run(`(() => {
      const orb = document.querySelector('#emotion-orb'); const box = orb.getBoundingClientRect();
      return !orb.hidden && box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight;
    })()`), true, 'the same always-visible orb remains inside every stage corner');
  }
  writeFileSync(path.join(tmpdir(),'jarvis-baby-audit-edge.png'),(await win.webContents.capturePage()).toPNG());
  win.destroy(); db.close(); repo.close(); lifecycle.close();
  clearTimeout(timeout);
  console.log('PASS: baby pointer/feed/storage checks; night/late-night/morning, transient return/reload/lock/resume, sleep priority, reduced motion, screenshots');
  app.quit();
}).catch(error => { console.error(error); app.exit(1); });
