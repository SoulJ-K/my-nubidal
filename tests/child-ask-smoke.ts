import assert from 'node:assert/strict';
import { app } from 'electron';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { BabyLifeRepository } from '../src/storage/baby-life-repository';
import { GrowthRepository } from '../src/storage/growth-repository';
import { LifecycleRepository } from '../src/storage/lifecycle-repository';
import { loadOrCreateEgg } from '../src/storage/pet-repository';
import { hatchScenes } from '../src/pet/lifecycle';
import { connectChildAsks, createPetWindow } from '../src/main/windows';

// The child's asks (D-089 (4)) in a hidden pet window: no OS window is shown or focused. Clocks are fake and daytime.
const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-child-ask-screen-'));
app.setPath('userData', directory); app.on('window-all-closed', () => {});
app.on('quit', () => { try { rmSync(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); } catch { console.warn('fixture retained'); } });
process.on('uncaughtException', error => { console.error(error); app.exit(1); });
const timeout = setTimeout(() => app.exit(2), 60000);
const pause = (ms = 60) => new Promise(resolve => setTimeout(resolve, ms));
async function until(check: () => Promise<boolean> | boolean, tries = 150) { for (let i = 0; i < tries; i++) { if (await check()) return; await pause(20); } throw new Error('UI_TIMEOUT'); }
const MIN = 60_000, DAY = 24 * 60 * MIN;
app.whenReady().then(async () => {
  app.dock?.hide();
  const lifecycle = new LifecycleRepository(directory, { namePolicy: { trim: true, maxCodePoints: 20 }, developmentTrigger: true });
  let saved = lifecycle.apply(0, { type: 'prepare' });
  for (const scene of hatchScenes) saved = lifecycle.apply(saved.revision, { type: 'witness', scene });
  saved = lifecycle.apply(saved.revision, { type: 'name', name: '청하기' }); lifecycle.close();
  // Baby time starts at a noon so its own day/night stays daytime whenever the suite runs.
  let babyNow = new Date(2026, 9, 20, 12).getTime();
  const baby = new BabyLifeRepository(directory, () => babyNow);
  const growth = new GrowthRepository(directory, () => babyNow + 21 * DAY);
  growth.prepareIfReady(); const grown = growth.becomeChild();
  let askNow = grown.childSinceMs! + 31 * MIN;
  const identity = loadOrCreateEgg(directory);
  let clicks = 0;
  // Drawn as the D-092 child: its orb is put away unless it plays or suggests.
  const pet = await createPetWindow(identity, false, () => {}, () => ({ ...identity, name: '청하기' }), baby, () => clicks++,
    undefined, undefined, undefined, undefined, undefined, () => 'child');
  pet.webContents.setBackgroundThrottling(false); pet.isVisible = () => true;
  const random: number[] = []; let busy = false; let isChild = true;
  connectChildAsks(pet, {
    child: () => isChild ? { childSinceMs: grown.childSinceMs!, orbId: saved.orbId! } : null,
    busy: () => busy, history: since => growth.askHistory(since), evidence: now => growth.askEvidence(now),
    record: record => growth.recordAsk(record), random: () => random.shift() ?? 1, now: () => askNow, idleSeconds: () => 0,
  });
  const run = (script: string) => pet.webContents.executeJavaScript(script);
  const askShown = () => run("document.querySelector('#egg').dataset.ask || ''");
  const output = path.resolve('.local/child-ask-screens'); mkdirSync(output, { recursive: true });
  const shot = async (name: string) => { await pause(500); writeFileSync(path.join(output, name), (await pet.webContents.capturePage()).toPNG()); };
  const history = () => growth.askHistory(0).map(r => `${r.kind}:${r.outcome}`);
  await until(async () => (await run("document.querySelector('#egg').classList.contains('baby-idle')")) === true);
  await shot('0-rest.png');

  // 1. 눌러 달라기 (choice 0 → the first possible kind): a click answers it, the input window opens as usual.
  random.push(0, 0);
  await until(async () => await askShown() === 'touch');
  assert.notEqual(await run("getComputedStyle(document.querySelector('#egg .shell')).translate"), 'none', 'the body leans');
  assert.equal(await run("getComputedStyle(document.querySelector('#emotion-orb')).opacity"), '0', 'the orb stays put away');
  await shot('1-ask-touch.png');
  await run('(async()=>{ window.petWindow.beginDrag(); await window.petWindow.endDrag(); })()');
  await until(async () => await askShown() === '');
  assert.equal(clicks, 1); assert.deepEqual(history(), ['touch:answered']);

  // 2. 놀아 달라기: the orb rolls toward the user; unanswered for 8 seconds it goes by quietly.
  askNow += 61 * MIN; random.push(0, 0.999);
  await until(async () => await askShown() === 'play');
  assert.match(await run("getComputedStyle(document.querySelector('#emotion-orb')).animationName"), /^ask-roll-(left|right)$/);
  await until(async () => await run("getComputedStyle(document.querySelector('#emotion-orb')).opacity") === '1');
  await shot('2-ask-play.png');
  askNow += 9000;
  await until(async () => await askShown() === '');
  assert.deepEqual(history(), ['touch:answered', 'play:passed']);
  await until(async () => await run("getComputedStyle(document.querySelector('#emotion-orb')).opacity") === '0');

  // 3. 먹이 기다리기 only when food is out; feeding answers it.
  askNow += 61 * MIN; babyNow += 3 * 60 * MIN + 10_000;
  // Watch the page only: window.babyLife.read() runs an inactive life tick, which would stop and restart solo play.
  await until(async () => await run("!document.querySelector('#food').hidden"), 200);
  // The jump also lets the baby's own 6-second orb play start (asks wait during play); let it start, then end.
  await pause(1500); babyNow += 7000;
  await until(async () => await run("document.querySelector('#emotion-orb').dataset.play !== 'true'"));
  random.push(0, 0.999);
  await until(async () => await askShown() === 'food');
  await shot('3-ask-food.png');
  const offer = (await run('window.babyLife.read()')).offerId;
  await run(`window.babyLife.feed(${JSON.stringify(offer)}, 116, 146)`);
  await until(() => history().length === 3);
  assert.deepEqual(history(), ['touch:answered', 'play:passed', 'food:answered']);
  // Let the meal (walk up to 20s + 5.5s eating) finish so the child is calm again for the limits below.
  babyNow += 60_000; await until(async () => !(await run('window.babyLife.read()'))?.meal, 300);

  // 4. Three a day: a fourth chance the same day shows nothing.
  askNow += 61 * MIN; random.push(0, 0);
  await pause(2500); assert.equal(await askShown(), ''); assert.equal(history().length, 3);
  // 5. The next day: not while the input window or a card is open, and never before the child stage.
  random.length = 0; askNow += DAY; busy = true; random.push(0, 0);
  await pause(2500); assert.equal(await askShown(), ''); busy = false;
  isChild = false; random.length = 0; random.push(0, 0);
  await pause(2500); assert.equal(await askShown(), ''); assert.equal(history().length, 3);
  console.log('PASS: child asks — click answers 눌러 달라기, 놀아 달라기 rolls the orb and goes by after 8s, 먹이 기다리기 only with food and answered by feeding, three a day, quiet while busy, none before the child stage');
  console.log(`SCREENSHOTS:${output}`);
  clearTimeout(timeout); growth.close(); app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
