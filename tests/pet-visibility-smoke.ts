import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { app, BrowserWindow, Menu, Notification, shell, Tray } from 'electron';
import { startJarvis } from '../src/main/app';
import { hatchScenes } from '../src/pet/lifecycle';
import { LifecycleRepository } from '../src/storage/lifecycle-repository';
import { BabyLifeRepository } from '../src/storage/baby-life-repository';
import { PetVisibilityRepository } from '../src/storage/pet-visibility-repository';
import { ScheduleRepository } from '../src/storage/schedule-repository';
import { FollowupRepository } from '../src/storage/followup-repository';
import { refreshBabyPresentation } from '../src/main/windows';

const mode = process.argv[2] ?? 'exercise';
const output = path.resolve('.local/pet-visibility', String(process.pid));
mkdirSync(output, { recursive: true });
const latest = path.resolve('.local/pet-visibility/latest.json');
const directory = mode === 'restart' ? JSON.parse(readFileSync(latest, 'utf8')).directory as string
  : mkdtempSync(path.join(tmpdir(), 'jarvis-visibility-screen-'));
assert.equal(path.dirname(directory), tmpdir().replace(/\/$/, ''));
assert.match(path.basename(directory), /^jarvis-visibility-screen-[\w-]+$/);
app.setPath('userData', directory);
app.setPath('sessionData', directory);
Menu.setApplicationMenu(null);
Notification.isSupported = () => false;
const opened: string[] = [];
shell.openExternal = async url => { opened.push(url); };
let menu: Menu;
const setMenu = Tray.prototype.setContextMenu;
Tray.prototype.setContextMenu = function(value) { if (value) menu = value; setMenu.call(this, value); };
let now = new Date(2026, 11, 7, 10).getTime();
Date.now = () => now;
if (mode !== 'restart') {
  const life = new LifecycleRepository(directory, { namePolicy: { trim: true, maxCodePoints: 20 }, developmentTrigger: true });
  let state = life.apply(0, { type: 'prepare' });
  for (const scene of hatchScenes) state = life.apply(state.revision, { type: 'witness', scene });
  life.apply(state.revision, { type: 'name', name: '시험 누비달' });
  life.close();
  const baby = new BabyLifeRepository(directory); baby.apply({ type: 'tick' }); baby.close();
  new PetVisibilityRepository(directory).save(true);
}
app.on('quit', () => { if (mode !== 'keep') rmSync(directory, { recursive: true, force: true }); });
const timeout = setTimeout(() => app.exit(2), 50_000);
const wait = (ms = 50) => new Promise(resolve => setTimeout(resolve, ms));
async function until(predicate: () => boolean | Promise<boolean>, label: string) {
  for (let n = 0; n < 100; n++) { if (await predicate()) return; await wait(); }
  throw new Error(`화면 조건 실패: ${label}`);
}
function click(label: string) {
  const item = menu.items.find(item => item.label === label);
  assert.ok(item?.enabled, label);
  item.click(undefined as never, undefined as never, undefined as never);
}
const snapshots: string[] = [];
const entranceActive = (pet: BrowserWindow): Promise<boolean> => pet.webContents.executeJavaScript(
  'document.querySelector("#egg").dataset.entrance === "true"'
);
async function capture(name: string, windows: BrowserWindow[]) {
  for (const [index, window] of windows.entries()) {
    assert.equal(window.isVisible(), true, name);
    await wait(350);
    if (window.webContents.getURL().endsWith('/index.html')) {
      // A newly revealed transparent window can have its first frame only partly painted.
      await until(async () => {
        const center = await window.webContents.executeJavaScript('(() => { const r=document.querySelector("#egg .shell").getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()');
        const image = await window.webContents.capturePage();
        const size = image.getSize(); const scale = size.width / window.getBounds().width;
        const index = (Math.floor(center.y * scale) * size.width + Math.floor(center.x * scale)) * 4 + 3;
        return image.toBitmap()[index] > 0;
      }, '펫 몸의 실제 화면 그리기');
    }
    const file = `${name}-${index}.png`;
    writeFileSync(path.join(output, file), (await window.webContents.capturePage()).toPNG());
    snapshots.push(file);
  }
}
const record = (id: string) => {
  const store = new FollowupRepository(directory);
  try { return structuredClone(store.get({ kind: 'alarm', id })!); } finally { store.close(); }
};
function insertAlarm(id: string, repeatPage?: string) {
  const store = new ScheduleRepository(directory);
  try {
    const due = new Date(now - 1000);
    const alarm = { kind: 'alarm' as const, content: `합성 알람 ${id}`, timeZone: 'UTC' };
    if (repeatPage) store.insertRecurrence({ ...alarm, id: 'daily', days: [0,1,2,3,4,5,6], label: '매일',
      hour: due.getUTCHours(), minute: due.getUTCMinutes(), createdAt: now - 5000, status: 'active' });
    store.insert({ ...alarm, id, dueAt: due.getTime(), localDateTime: due.toISOString().slice(0, 16).replace('T', ' '),
      utcOffsetMinutes: 0 }, now - 5000, repeatPage ? 'daily' : null);
    if (repeatPage) assert.ok(store.setPageUrl(store.all().find(row => row.id === id)!, repeatPage));
  }
  finally { store.close(); }
}
startJarvis({ notifySchedule: (_item, report) => report('unsupported'), onFailure: () => app.exit(1), onReady: async pet => {
  try {
    const card = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith('/result-card.html'))!;
    const prompt = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith('/prompt.html'))!;
    assert.ok(card && prompt);
    assert.equal(pet.isVisible(), false, '저장된 숨김 상태로 시작');
    assert.ok(menu.items.some(item => item.label === '펫 다시 보이기'));
    app.emit('activate');
    assert.equal(pet.isVisible(), false, '활성화로 숨김 해제하지 않음');
    click('펫을 처음 위치로');
    assert.equal(pet.isVisible(), false, '위치 초기화로 숨김 해제하지 않음');
    assert.equal(await entranceActive(pet), false, '숨김 상태로 시작할 때 등장 연출 없음');
    if (mode !== 'restart') {
      click('펫 다시 보이기');
      await until(async () => pet.isVisible() && await entranceActive(pet), '메뉴에서 다시 보이면 등장 연출 재생');
      await capture('normal', [pet]);
      click('펫 숨기기');
      assert.equal(pet.isVisible(), false);
      assert.equal(new PetVisibilityRepository(directory).read(), true);
      await until(async () => !await entranceActive(pet), '재생 중 숨기면 등장 연출 취소');
      click('펫 다시 보이기');
      await until(async () => pet.isVisible() && await entranceActive(pet), '직접 다시 보일 때마다 재생');
      await until(async () => !await entranceActive(pet), '등장 연출 종료');
      click('펫 숨기기');
      assert.equal(pet.isVisible(), false);

      now += 30 * 60_000;
      await until(async () => pet.isVisible() && await pet.webContents.executeJavaScript('window.babyLife.read().then(v => Boolean(v.offerId))'), '먹이 표시');
      assert.equal(await entranceActive(pet), false, '먹이 때문에 나타날 때 등장 연출 없음');
      await capture('food', [pet]);
      const meal = await pet.webContents.executeJavaScript('window.babyLife.read().then(v => window.babyLife.feed(v.offerId, 250, 210))');
      assert.ok(meal.meal);
      await capture('approaching', [pet]);
      now += meal.meal.approachMs;
      await until(() => pet.webContents.executeJavaScript('window.babyLife.read().then(v => v.behavior === "eating")'), '식사');
      assert.equal(await entranceActive(pet), false, '식사에 등장 연출 없음');
      await capture('eating', [pet]);
      const page = 'https://example.test/daily';
      insertAlarm('a', page);
      await until(() => card.isVisible(), '식사 중 알람');
      assert.deepEqual(opened, [page], '숨김 중 반복 알람이 울리면 웹페이지도 열림');
      await capture('overlap', [pet, card]);
      const before = record('a');
      click('지금 다시 숨기기');
      await wait(1250);
      assert.equal(pet.isVisible(), false);
      assert.equal(card.isVisible(), false);
      assert.deepEqual(record('a'), before, '바로 숨기기는 알림 확인·완료가 아님');

      insertAlarm('b');
      await until(async () => pet.isVisible() && card.isVisible() && (await card.webContents.executeJavaScript('window.assistantPanel.read()')).card?.id === 'b', '새 알람은 표시');
      assert.equal(await entranceActive(pet), false, '새 알람으로 나타날 때 등장 연출 없음');
      await capture('new-alarm', [pet, card]);
      await card.webContents.executeJavaScript('window.assistantPanel.action({type:"done",kind:"alarm",id:"b",round:0})');
      await until(() => !pet.isVisible() && !card.isVisible(), '현재 이유는 계속 숨김');

      await prompt.webContents.executeJavaScript('window.assistantPanel.action({type:"ack",kind:"alarm",id:"a"})');
      await until(() => pet.isVisible() && card.isVisible(), '직접 확인으로 다시 열기');
      await card.webContents.executeJavaScript('window.assistantPanel.action({type:"later",kind:"alarm",id:"a",round:0,delayMs:60000})');
      await until(() => !pet.isVisible(), '재알림 예약 뒤 숨김');
      now += 60_000;
      await until(async () => pet.isVisible() && card.isVisible() && record('a').round === 1, '다음 재알림');
      assert.deepEqual(opened, [page], '카드를 다시 열거나 재알림이 울려도 같은 페이지를 다시 열지 않음');
      assert.equal(await entranceActive(pet), false, '재알림으로 나타날 때 등장 연출 없음');
      await capture('reminder', [pet, card]);
      const stale = await card.webContents.executeJavaScript('window.assistantPanel.action({type:"reopen-pages",kind:"alarm",id:"a",round:0})');
      assert.equal(stale.ok, false);
      const pending = record('a');
      await until(() => card.webContents.executeJavaScript('document.querySelector("#reopen-pages").offsetHeight > 0'), '재알림 카드의 다시 열기');
      await card.webContents.executeJavaScript('document.querySelector("#reopen-pages").click()');
      await until(() => opened.length === 2, '직접 다시 열기');
      assert.deepEqual(opened, [page, page]);
      assert.deepEqual(record('a'), pending);
      await card.webContents.executeJavaScript('window.assistantPanel.action({type:"done",kind:"alarm",id:"a",round:1})');
      await until(() => !pet.isVisible(), '재알림 처리 뒤 숨김');

      assert.equal((await prompt.webContents.executeJavaScript('window.timerPanel.submit("visibility-timer","1초 타이머")')).ok, true);
      await until(async () => pet.isVisible() && card.isVisible() && (await card.webContents.executeJavaScript('window.assistantPanel.read()')).card?.kind === 'timer', '타이머');
      assert.equal(await entranceActive(pet), false, '타이머로 나타날 때 등장 연출 없음');
      await capture('timer', [pet, card]);
      assert.equal(await card.webContents.executeJavaScript('document.querySelector("#reopen-pages").hidden'), true);
      await card.webContents.executeJavaScript('window.assistantPanel.read().then(v => window.assistantPanel.action({type:"done",kind:"timer",id:v.card.id,round:v.card.round}))');
      await until(() => !pet.isVisible(), '타이머 처리 뒤 숨김');
      assert.equal(new PetVisibilityRepository(directory).read(), true);
      refreshBabyPresentation(pet);
      writeFileSync(latest, JSON.stringify({ directory, output, snapshots }));
    }
    writeFileSync(path.join(output, 'result.json'), JSON.stringify({ mode, passed: true, petVisible: pet.isVisible(), cardVisible: card.isVisible(), snapshots,
      menu: menu.items.map(item => ({ label: item.label, enabled: item.enabled })) }, null, 2));
    // Let the initial/last renderer refresh settle before the app removes its IPC handlers.
    await wait(700);
    console.log(`PASS: pet visibility ${mode}; ${snapshots.length} captures; isolated profile only`);
    clearTimeout(timeout); app.quit();
  } catch (error) { console.error(error); clearTimeout(timeout); app.exit(1); }
} });
