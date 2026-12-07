import assert from 'node:assert/strict';
import { app } from 'electron';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { TimerService } from '../src/assistant/timer';
import { MemoService } from '../src/assistant/memos';
import { ChildOnboarding } from '../src/main/child-onboarding';
import { OnboardingRepository } from '../src/storage/onboarding-repository';
import { ReminderService } from '../src/assistant/reminders';
import { TaskService } from '../src/assistant/tasks';
import { createPromptWindows } from '../src/main/prompt-window';
import { connectMorningGuidance, createPetWindow } from '../src/main/windows';
import { hatchScenes } from '../src/pet/lifecycle';
import { MORNING } from '../src/pet/morning-guidance';
import { taskDate } from '../src/shared/task';
import { BabyLifeRepository } from '../src/storage/baby-life-repository';
import { GrowthRepository } from '../src/storage/growth-repository';
import { LifecycleRepository } from '../src/storage/lifecycle-repository';
import { loadOrCreateEgg } from '../src/storage/pet-repository';
import { ScheduleRepository } from '../src/storage/schedule-repository';
import { TimerRepository } from '../src/storage/timer-repository';
import { createAssistantFixture } from './assistant-fixture';

const root = mkdtempSync(path.join(tmpdir(), 'jarvis-morning-screen-'));
app.setPath('userData', root);
app.on('window-all-closed', () => {});
app.on('quit', () => rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }));
const timeout = setTimeout(() => app.exit(2), 45_000);
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function until(label: string, condition: () => unknown | Promise<unknown>) {
  for (let i = 0; i < 100; i++) { if (await condition()) return; await wait(50); }
  throw Error(`UI_TIMEOUT: ${label}`);
}

app.whenReady().then(async () => {
  app.dock?.hide();
  const lifecycle = new LifecycleRepository(root, { namePolicy: { trim: true, maxCodePoints: 20 }, developmentTrigger: true });
  let saved = lifecycle.apply(0, { type: 'prepare' });
  for (const scene of hatchScenes) saved = lifecycle.apply(saved.revision, { type: 'witness', scene });
  lifecycle.apply(saved.revision, { type: 'name', name: '안내 시험' });
  const nowAt = (day: number, hour: number) => new Date(2026, 10, day, hour).getTime();
  let now = nowAt(19, 9), elapsed = 0, idle = 0;
  const babyNow = now;
  const baby = new BabyLifeRepository(root, () => babyNow);
  const growth = new GrowthRepository(root);
  const ready = new GrowthRepository(root, () => babyNow + 22 * 86_400_000);
  ready.prepareIfReady(); ready.becomeChild(); ready.close();
  growth.recordMorningGuidance({ shownOn: '2026-11-18', passes: 1, restUntil: null });
  let history = growth.read()?.morningGuidance;
  let panels: Awaited<ReturnType<typeof createPromptWindows>>;
  const identity = loadOrCreateEgg(root);
  const pet = await createPetWindow(identity, false, () => {}, () => ({ ...identity, name: '안내 시험' }),
    baby, () => panels.open(), undefined, undefined, undefined, undefined, undefined, () => 'child');
  pet.webContents.setBackgroundThrottling(false);
  const timers = new TimerService(new TimerRepository(root), { wall: () => now, monotonic: () => elapsed },
    reply => reply('failed'), () => {});
  const schedules = new ReminderService(new ScheduleRepository(root), () => now, (_row, reply) => reply('failed'), () => {});
  const tasks = new TaskService(root, () => now);
  const fixture = createAssistantFixture(root, timers, schedules, () => now, () => {}, () => 'baby');
  fixture.controller.useTasks(tasks);
  fixture.controller.allowProposals(() => ({ on: true, since: 0 }), at => history?.shownOn === taskDate(at));
  const guideStore = new OnboardingRepository(root);
  const memos = new MemoService(root, () => now, () => true);
  const childGuide = new ChildOnboarding(guideStore, id => schedules.oneTimeRecord(id), memos, () => true,
    () => panels?.guideChanged(), () => assert.fail('unexpected child guide failure'));
  panels = await createPromptWindows(timers, false, schedules, undefined, { ...fixture.assistant, tasks, childGuide });
  panels.prompt.webContents.setBackgroundThrottling(false);
  const petJS = (js: string) => pet.webContents.executeJavaScript(js);
  const promptJS = (js: string) => panels.prompt.webContents.executeJavaScript(js);
  const gesture = () => petJS("document.querySelector('#egg').hasAttribute('data-morning')");
  const output = path.resolve(process.env.JARVIS_MORNING_SCREENS ?? 'out/morning-guidance-screens');
  mkdirSync(output, { recursive: true });
  const shot = async (name: string, window = pet) =>
    writeFileSync(path.join(output, name + '.png'), (await window.webContents.capturePage()).toPNG());

  now = nowAt(18, 9);
  for (const text of ['오늘 분리수거 추가해 줘', '내일 도서 반납 추가해 줘']) {
    const draft = tasks.ask(text);
    assert.ok(draft?.kind === 'confirm');
    assert.equal(tasks.confirm(draft.token).ok, true);
  }
  now = nowAt(19, 9);
  assert.equal(schedules.preview('meeting', '오늘 오후 2시 회의 리마인더').ok, true);
  assert.equal(schedules.confirm('meeting').ok, true);
  let eligibleReads = 0;
  const interrupt = connectMorningGuidance(pet, {
    settings: () => ({ on: true }), history: () => history,
    eligible: at => { eligibleReads++; return fixture.controller.morningEligible(at); },
    save: next => { history = growth.recordMorningGuidance(next).morningGuidance; },
    busy: () => panels.prompt.isVisible(),
    openToday: viewed => panels.open(viewed),
    reportFailure: () => assert.fail('unexpected guidance failure'),
    clock: { now: () => now, elapsed: () => elapsed, idleSeconds: () => idle },
  });
  panels.prompt.on('show', interrupt);
  pet.showInactive();
  await until('child', () => petJS("document.querySelector('#egg').dataset.growth === 'child' && !document.hidden"));
  await wait(1100);
  assert.equal(eligibleReads, 0);
  await shot('01-quiet');
  now += MORNING.warmup - 1; elapsed = MORNING.warmup - 1; idle = 12;
  await wait(1100);
  assert.equal(await gesture(), false);
  assert.equal(eligibleReads, 0);
  now++; elapsed++;
  await until('gesture', gesture);
  assert.equal(panels.prompt.isVisible(), false);
  assert.equal(eligibleReads, 1);
  await wait(330);
  await shot('02-gesture');
  await petJS('(async()=>{ window.petWindow.beginDrag(); await window.petWindow.endDrag(); })()');
  await until('same today list', () => promptJS("!document.querySelector('#today-summary').hidden && !!document.querySelector('[data-today=\"reminder:meeting\"]')"));
  await until('accepted after paint', () => history?.passes === 0);
  assert.equal(await promptJS("document.querySelectorAll('#today-groups h3').length"), 3);
  const groups = await promptJS("document.querySelector('#today-groups').textContent");
  for (const value of ['시각 없는 할 일', '이전 날짜의 남은 할 일', '오늘 예정', '도서 반납', '분리수거', '회의']) assert.match(groups, new RegExp(value));
  await until('the first real morning list explains the gesture', () => promptJS("!document.querySelector('#morning-explanation').hidden"));
  assert.equal(guideStore.read('child')!.morningExplained, true);
  assert.equal(guideStore.read('child')!.step, 'offer', 'the contextual explanation does not start the guide');
  await shot('03-today', panels.prompt);
  for (const text of ['오늘은 스케줄 좀 보여줘?', '오늘 뭐 해야 돼?', '오늘은 할 일 목록']) {
    await promptJS(`(async()=>{const input=document.querySelector('#request');input.value=${JSON.stringify(text)};input.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('#timer-form').requestSubmit();})()`);
    await until(text, () => promptJS("!document.querySelector('#today-summary').hidden && document.querySelector('#request').value === ''"));
    assert.equal(await promptJS("document.querySelector('#morning-explanation').hidden"), true);
  }
  await promptJS('window.timerPanel.close()');
  await until('dismissed', () => !panels.prompt.isVisible());
  await wait(1100);
  assert.equal(await gesture(), false);
  assert.equal(eligibleReads, 1);
  await shot('04-after-acceptance');

  pet.webContents.debugger.attach();
  await pet.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
  });
  now = nowAt(20, 9); elapsed += 86_400_000; idle = 0;
  await wait(1100);
  now += MORNING.warmup; elapsed += MORNING.warmup; idle = 12;
  await until('next day gesture', gesture);
  assert.equal(await petJS("getComputedStyle(document.querySelector('#emotion-orb')).animationName"), 'none');
  await shot('06-reduced-motion');
  pet.webContents.debugger.detach();
  panels.open(); // A regular window action interrupts the gesture.
  await until('interrupted', async () => !(await gesture()));
  assert.equal(await promptJS("document.querySelector('#today-summary').hidden"), true);
  assert.equal(history?.passes, 0);
  await shot('05-interrupted', panels.prompt);
  await promptJS('window.timerPanel.close()');
  await wait(1100);
  assert.equal(await gesture(), false);
  assert.equal(eligibleReads, 2);

  pet.destroy(); panels.dispose(); fixture.dispose();
  lifecycle.close(); baby.close(); growth.close(); timers.dispose(); schedules.dispose(); tasks.dispose();
  clearTimeout(timeout);
  console.log(`PASS morning gesture, click/paint, three today groups, manual queries, interruption and daily deduplication: ${output}`);
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
