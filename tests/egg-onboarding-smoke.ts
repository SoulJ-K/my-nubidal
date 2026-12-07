import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { app } from 'electron';
import { ReminderService } from '../src/assistant/reminders';
import { TimerService } from '../src/assistant/timer';
import { EggOnboarding } from '../src/main/egg-onboarding';
import { createPromptWindows } from '../src/main/prompt-window';
import { OnboardingRepository } from '../src/storage/onboarding-repository';
import { loadOrCreateEgg } from '../src/storage/pet-repository';
import { ScheduleRepository } from '../src/storage/schedule-repository';
import { TimerRepository } from '../src/storage/timer-repository';
import { createAssistantFixture } from './assistant-fixture';

const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-egg-guide-screen-'));
app.setPath('userData', directory);
app.setPath('sessionData', directory);
app.on('window-all-closed', () => {});
app.on('quit', () => rmSync(directory, { recursive: true, force: true, maxRetries: 3 }));
const timeout = setTimeout(() => app.exit(2), 30_000);

app.whenReady().then(async () => {
  app.dock?.hide();
  loadOrCreateEgg(directory);
  const out = path.resolve('out/egg-onboarding-screens');
  mkdirSync(out, { recursive: true });
  let time = new Date(2026, 10, 20, 10).getTime();
  let stage: 'egg' | 'baby' = 'egg';
  const now = () => time;
  let refresh = () => {};
  let notify = () => {};
  let outcome: 'failed' | 'shown' = 'failed';
  const timers = new TimerService(new TimerRepository(directory), { wall: now, monotonic: now }, (report, item) => {
    report(outcome);
    if (item) guide.timerChanged(item.id);
  }, () => refresh());
  const schedules = new ReminderService(new ScheduleRepository(directory), now, undefined, () => refresh());
  const fixture = createAssistantFixture(directory, timers, schedules, now, () => refresh(), () => stage);
  const guide = new EggOnboarding(new OnboardingRepository(directory), true, {
    timer: id => timers.record(id), schedule: id => schedules.oneTimeRecord(id),
    cancel: action => fixture.controller.action(action), available: () => true,
    changed: () => notify(), failure: () => assert.fail('unexpected onboarding write failure'),
  });
  const panels = await createPromptWindows(timers, false, schedules, undefined, { ...fixture.assistant, guide });
  const contents = panels.prompt.webContents;
  contents.setBackgroundThrottling(false);
  refresh = panels.refresh;
  notify = panels.guideChanged;
  const run = async <T = unknown>(source: string): Promise<T> => {
    try { return await contents.executeJavaScript(source); }
    catch (error) { throw new Error(`Renderer check failed: ${source}`, { cause: error }); }
  };
  const wait = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms));
  const until = async (source: string) => {
    for (let attempt = 0; attempt < 80; attempt++) { if (await run(source)) return; await wait(); }
    throw new Error(`Screen did not settle: ${source}`);
  };
  const click = (selector: string) => run(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const button = (label: string, selector = '#egg-guide-actions button') => run(`
    [...document.querySelectorAll(${JSON.stringify(selector)})].find(node => node.textContent === ${JSON.stringify(label)}).click()`);
  const shows = (value: string, selector = '#egg-guide') =>
    until(`(() => { const node = document.querySelector(${JSON.stringify(selector)}); return !!node && !node.hidden && node.textContent.includes(${JSON.stringify(value)}); })()`);
  const send = (text: string) => run(`(() => {
    const input = document.querySelector('#request');
    input.value = ${JSON.stringify(text)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#timer-form').requestSubmit();
  })()`);
  const shot = async (name: string, selector = '#egg-guide') => {
    await run(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'start'})`);
    await wait(85);
    assert.equal(await run('document.documentElement.scrollWidth <= window.innerWidth'), true, name);
    const image = await contents.capturePage();
    assert.equal(image.isEmpty(), false, name);
    writeFileSync(path.join(out, name + '.png'), image.toPNG());
  };
  try {
    await assert.rejects(panels.notice.webContents.executeJavaScript('window.onboarding.read()'));
    panels.open(); await shows('해볼까요?'); await shot('01-offer');
    await button('안내 시작'); await shows('입력창 열기'); await shot('02-intro');
    assert.equal(await run('document.querySelector("#request").getClientRects().length'), 0);
    await button('입력창 열기'); await shows('짧은 타이머 부탁하기'); await shot('03-timer-consent');
    await send('3초 타이머');
    await shows('체험 시작을 먼저', '#result');
    assert.equal(timers.records().length, 0);
    await button('타이머 체험 시작'); await shows('1분 이내의');
    await send('2분 타이머'); await shows('1분 이내로 부탁', '#result');
    await shot('04-invalid-timer');
    assert.equal(timers.records().length, 0);
    await send('차 3 초 타이머'); await shows('타이머가 등록됐어요'); await shot('05-waiting');
    const first = timers.records()[0];
    assert.match(first.id, /^guide-/);
    assert.equal(first.title, '차');
    time += 3000; timers.tick();
    await shows('배너가 보이지 않았다면');
    assert.equal(await run('document.querySelector("#egg-guide").textContent.includes("시스템 알림을 봤어요")'), false);
    assert.equal(await run("(async () => (await window.onboarding.act('seen'))?.step)()"), 'waiting');
    await shot('06-notice-failed');
    await button('타이머 다시 해보기'); await shows('타이머 체험 시작');
    await button('타이머 체험 시작'); await shows('1분 이내의');
    outcome = 'shown';
    await send('4초 타이머 계란'); await shows('타이머가 등록됐어요');
    time += 4000; timers.tick();
    await shows('시스템 알림을 봤어요'); await shot('07-notice-seen-choice');
    assert.equal(guide.view()?.step, 'waiting');
    await button('시스템 알림을 봤어요'); await shows('알림 체험 시작'); await shot('08-schedule-consent');
    await button('알림 체험 시작'); await shows('시각과 내용을');
    await send('매일 오후 3시에 물 마시기 리마인더해줘');
    await shows('한 번만 울리는', '#result');
    assert.equal(schedules.records().length, 0);
    await send('내일 15:00에 물 한 잔 알려줘');
    await shows('물 한 잔', '#schedule-confirmation'); await shot('09-schedule-preview', '#schedule-confirmation');
    assert.equal(schedules.records().length, 0);
    await click('#schedule-confirm'); await shows('목록에서 체험 알림');
    const target = 'article[data-guide-target]';
    await shows('이 항목을 찾았어요', target);
    assert.equal(await run('!!document.querySelector("article[data-guide-target] [data-cancel-item]")'), false);
    await shot('10-list', target);
    const id = schedules.records()[0].id;
    assert.equal(schedules.oneTimeRecord(id)?.status, 'pending');
    stage = 'baby'; await button('나중에 이어하기'); await until('document.querySelector("#egg-guide").hidden');
    await shot('11-paused', 'main');
    await click('#close');
    for (let attempt = 0; panels.prompt.isVisible() && attempt < 80; attempt++) await wait();
    assert.equal(panels.prompt.isVisible(), false);
    panels.open(undefined, true); guide.open();
    try { await shows('이 항목을 찾았어요', target); }
    catch (error) {
      console.error('Resume state', guide.view()?.step, panels.prompt.isVisible(), await run('document.querySelector("#egg-guide-title").textContent'));
      throw error;
    }
    await button('이 항목을 찾았어요', target + ' button'); await shows('체험 알림 취소하기'); await shot('12-cancel', target);
    await button('취소', target + ' button'); await shows('체험 알림이 취소됐어요'); await shot('13-cleanup');
    assert.equal(schedules.oneTimeRecord(id)?.status, 'cancelled');
    await button('남은 체험 항목 취소'); await shows('알 안내를 마쳤어요'); await shot('14-finished');
    assert.ok(timers.records().every(row => row.status === 'cancelled'));
    await button('안내 다시 보기'); await shows('입력창 열기');
    await button('안내 건너뛰기'); await shows('여기서 안내 마치기');
    panels.prompt.setContentSize(380, 460);
    await shot('15-skip-narrow');
    await button('안내 마치기'); await shows('알 안내를 건너뛰었어요'); await shot('16-skipped');
    console.log('PASS: offer, open, write consent, timed result, failed delivery retry, exact schedule list and cancel, pause, cleanup, replay, skip');
  } finally {
    panels.dispose(); fixture.dispose(); timers.dispose(); schedules.dispose();
  }
  clearTimeout(timeout);
  app.quit();
}).catch(error => {
  console.error(error);
  clearTimeout(timeout);
  app.exit(1);
});
