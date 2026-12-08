import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ADULT_GROWTH_MS, becomeAdult, inviteAdult, growthInvitable, growthOfferable, initialGrowth, markChildReady, markInvited, nextGrowthScene, validateGrowth, witnessGrowth, type Growth } from '../src/pet/growth';
import { hatchScenes } from '../src/pet/lifecycle';
import { BabyLifeRepository } from '../src/storage/baby-life-repository';
import { GrowthRepository } from '../src/storage/growth-repository';
import { LifecycleRepository } from '../src/storage/lifecycle-repository';

const HOUR = 60 * 60 * 1000, DAY = 24 * HOUR;
const READY = new Date(2026, 10, 3, 21).getTime();          // ready at 9 p.m.
const ready = markChildReady(initialGrowth(), READY);

test('the scene goes curl → glow → settled (child) → met → introduced, one step at a time', () => {
  assert.equal(nextGrowthScene(initialGrowth()), null, 'nothing before readiness');
  assert.equal(nextGrowthScene(ready), 'curl');
  assert.throws(() => witnessGrowth(ready, 'glow', READY), /GROWTH_SCENE_ORDER/);
  let s: Growth = ready;
  for (const scene of ['curl', 'glow'] as const) { s = witnessGrowth(s, scene, READY + DAY); assert.equal(s.stage, 'baby'); validateGrowth(s); }
  s = witnessGrowth(s, 'settled', READY + DAY + 5000);
  assert.equal(s.stage, 'child'); assert.equal(s.childSinceMs, READY + DAY + 5000); validateGrowth(s);
  s = witnessGrowth(s, 'met', READY + DAY + 7000);
  s = witnessGrowth(s, 'introduced', READY + DAY + 9000);
  assert.equal(nextGrowthScene(s), null);
  assert.throws(() => witnessGrowth(s, 'curl', READY + DAY), /GROWTH_SCENE_ORDER/);
  // A child and its scene must agree; unknown scenes are refused.
  for (const bad of [{ ...ready, scene: 'settled' }, { ...s, stage: 'baby', childSinceMs: null }, { ...ready, scene: 'dance' }, { ...initialGrowth(), scene: 'curl' }])
    assert.throws(() => validateGrowth(bad as Growth), /INVALID_GROWTH/);
});

test('the ready day shows only the omen; from the next device day it is offered, the invite once a day', () => {
  assert.equal(growthOfferable(ready, READY + 2 * HOUR), false, 'same calendar day (11 p.m.)');
  assert.equal(growthOfferable(ready, READY + 4 * HOUR), true, 'after midnight');
  assert.equal(growthInvitable(ready, READY + 4 * HOUR), true);
  const invited = markInvited(ready, READY + 4 * HOUR);
  assert.equal(growthInvitable(invited, READY + 10 * HOUR), false, 'already today');
  assert.equal(growthInvitable(invited, READY + 28 * HOUR), true, 'the next day again');
  const begun = witnessGrowth(ready, 'curl', READY + DAY);
  assert.equal(growthInvitable(begun, READY + 2 * DAY), false, 'once begun, only the menu resumes it');
  assert.equal(growthOfferable(begun, READY + 2 * DAY), true);
  validateGrowth(invited);
  assert.throws(() => validateGrowth({ ...ready, invitedOn: 'tomorrow' }), /INVALID_GROWTH/);
});

test('scenes and the invite are saved as they happen and resume after a restart', t => {
  const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-growth-scene-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const lifecycle = new LifecycleRepository(directory, { namePolicy: { trim: true, maxCodePoints: 20 }, developmentTrigger: true });
  let s = lifecycle.apply(0, { type: 'prepare' });
  for (const scene of hatchScenes) s = lifecycle.apply(s.revision, { type: 'witness', scene });
  lifecycle.apply(s.revision, { type: 'name', name: '별' }); lifecycle.close();
  const baby = new BabyLifeRepository(directory); const start = baby.read()!.observedAtMs; baby.close();
  let now = start + 21 * DAY;
  let growth = new GrowthRepository(directory, () => now);
  assert.throws(() => growth.witness('curl'), /GROWTH_SCENE_ORDER/, 'not before readiness');
  growth.prepareIfReady();
  now += DAY;
  assert.equal(growth.invite(), true); assert.equal(growth.invite(), false, 'once a day');
  growth.witness('curl'); growth.close();
  growth = new GrowthRepository(directory, () => now);
  assert.equal(growth.read()!.scene, 'curl');
  assert.equal(nextGrowthScene(growth.read()!), 'glow', 'resumes where it stopped');
  assert.throws(() => growth.witness('settled'), /GROWTH_SCENE_ORDER/);
  growth.witness('glow'); growth.witness('settled');
  assert.equal(growth.read()!.stage, 'child');
  growth.witness('met'); growth.witness('introduced');
  assert.equal(nextGrowthScene(growth.read()!), null);
  growth.close();
});

test('the existing introduction consumes the AI notice only after a current, visible display report', async () => {
  const { EventEmitter } = await import('node:events');
  const { pathToFileURL } = await import('node:url');
  const messages: { card: unknown; token?: number }[] = [];
  const frame = { url: pathToFileURL(path.resolve(__dirname, '../src/renderer/index.html')).href };
  const contents = Object.assign(new EventEmitter(), {
    mainFrame: frame,
    send: (channel: string, card: unknown, token?: number) => {
      if (channel === 'growth:card') messages.push({ card, token });
    },
  });
  let visible = true, minimized = false;
  const window = Object.assign(new EventEmitter(), {
    webContents: contents, isDestroyed: () => false, isVisible: () => visible, isMinimized: () => minimized,
  });
  const powerMonitor = new EventEmitter();
  type Handler = (event: { sender: unknown; senderFrame: typeof frame }, ...args: unknown[]) => unknown;
  const handlers = new Map<string, Handler>();
  const ipcMain = {
    handle: (channel: string, handler: Handler) => handlers.set(channel, handler),
    removeHandler: (channel: string) => handlers.delete(channel),
  };
  const loader = require('node:module') as { _load: (name: string, ...args: unknown[]) => unknown };
  const load = loader._load;
  let create: typeof import('../src/main/growth-scene').createGrowthScene;
  try {
    loader._load = (name, ...args) => name === 'electron' ? { ipcMain, powerMonitor } : load(name, ...args);
    ({ createGrowthScene: create } = require('../src/main/growth-scene'));
  } finally { loader._load = load; }

  let state = ready;
  let at = READY + DAY;
  for (const phase of ['curl', 'glow', 'settled', 'met'] as const) state = witnessGrowth(state, phase, at);
  let growthWrites = 0, noticeWrites = 0, guidesOpened = 0, pending = true;
  const repo = { read: () => state, witness: (phase: Parameters<typeof witnessGrowth>[1]) => {
    growthWrites++; state = witnessGrowth(state, phase, at); return state;
  } };
  const scene = create(window as unknown as import('electron').BrowserWindow, repo as GrowthRepository, {
    now: () => at, changed: () => {}, openChildGuide: () => { guidesOpened++; },
    aiNotice: { pending: () => pending, displayed: () => { noticeWrites++; pending = false; return true; } },
  });
  const invoke = (channel: string, ...args: unknown[]) =>
    handlers.get(channel)!({ sender: contents, senderFrame: frame }, ...args);

  try {
    assert.equal(scene.open(), true);
    let offered = messages.at(-1)!;
    assert.equal(offered.card, 'intro');
    assert.equal(typeof offered.token, 'number');
    assert.equal(noticeWrites, 0);
    invoke('growth:answer', false);
    assert.equal(growthWrites, 1);
    assert.equal(invoke('growth:intro-viewed', offered.token), false, 'a closed card cannot consume the notice');

    assert.equal(scene.click(false), false);
    assert.equal(scene.click(true), true, 'an existing child uses the same card');
    offered = messages.at(-1)!;
    visible = false; window.emit('hide');
    assert.equal(invoke('growth:intro-viewed', offered.token), false);
    visible = true; window.emit('show');
    assert.notEqual(messages.at(-1)?.token, offered.token);
    offered = messages.at(-1)!;
    minimized = true; window.emit('minimize');
    assert.equal(invoke('growth:intro-viewed', offered.token), false);
    minimized = false; window.emit('restore');
    offered = messages.at(-1)!;
    powerMonitor.emit('lock-screen');
    assert.equal(invoke('growth:intro-viewed', offered.token), false);
    powerMonitor.emit('unlock-screen');
    offered = messages.at(-1)!;
    contents.emit('did-start-loading');
    assert.equal(invoke('growth:intro-viewed', offered.token), false);
    contents.emit('did-finish-load');
    assert.equal(invoke('growth:intro-viewed', offered.token), false);
    assert.equal(noticeWrites, 0);

    offered = messages.at(-1)!;
    assert.equal(handlers.get('growth:intro-viewed')!({ sender: {}, senderFrame: frame }, offered.token), false);
    assert.equal(invoke('growth:intro-viewed', offered.token), true);
    assert.equal(invoke('growth:intro-viewed', offered.token), false);
    assert.equal(noticeWrites, 1);
    invoke('growth:answer', true);
    assert.equal(growthWrites, 1, 'the upgrade card does not replay or save the growth scene');
    assert.equal(guidesOpened, 1);
    assert.equal(scene.click(true), false);
    assert.equal(scene.menuLabel(), null, 'a completed child scene has no growth menu before adult readiness');
    at += ADULT_GROWTH_MS;
    assert.equal(scene.menuLabel(), '성체 성장 함께 보기');
    state = inviteAdult(state, at);
    assert.equal(scene.menuLabel(), '성체 성장 함께 보기', 'an invitation alone is not a started growth scene');
    state = becomeAdult(state, at);
    assert.equal(scene.menuLabel(), null, 'adult completion removes growth menus');
    state = { ...state, scene: 'met' };
    validateGrowth(state);
    assert.equal(scene.menuLabel(), null, 'a leftover earlier-stage introduction cannot add a growth menu for an adult');
  } finally { scene.dispose(); }
});
