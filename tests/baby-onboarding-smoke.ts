import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { app, shell } from 'electron';
import { ReminderService } from '../src/assistant/reminders';
import { TaskService } from '../src/assistant/tasks';
import { TimerService } from '../src/assistant/timer';
import { BabyOnboarding } from '../src/main/baby-onboarding';
import { createPromptWindows } from '../src/main/prompt-window';
import { taskDate } from '../src/shared/task';
import { OnboardingRepository } from '../src/storage/onboarding-repository';
import { loadOrCreateEgg } from '../src/storage/pet-repository';
import { ScheduleRepository } from '../src/storage/schedule-repository';
import { TimerRepository } from '../src/storage/timer-repository';
import { createAssistantFixture } from './assistant-fixture';

const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-baby-guide-screen-'));
app.setPath('userData', directory);
app.setPath('sessionData', directory);
app.on('window-all-closed', () => {});
app.on('quit', () => rmSync(directory, { recursive: true, force: true, maxRetries: 3 }));
const timeout = setTimeout(() => app.exit(2), 45_000);

app.whenReady().then(async () => {
  app.dock?.hide();
  loadOrCreateEgg(directory);
  const out = path.resolve('out/baby-onboarding-screens');
  mkdirSync(out, { recursive: true });
  const now = Date.now;
  let stage: 'egg' | 'baby' = 'egg';
  let panels: Awaited<ReturnType<typeof createPromptWindows>>;
  const refresh = () => panels?.refresh();
  const timers = new TimerService(new TimerRepository(directory), { wall: now, monotonic: now },
    report => report('unsupported'), refresh);
  const schedules = new ReminderService(new ScheduleRepository(directory), now, undefined, refresh);
  const fixture = createAssistantFixture(directory, timers, schedules, now, refresh, () => stage);
  const tasks = new TaskService(directory, now, () => stage === 'baby');
  fixture.controller.useTasks(tasks);
  const store = new OnboardingRepository(directory);
  const guide = new BabyOnboarding(store, tasks, () => stage === 'baby', () => panels?.guideChanged(),
    () => assert.fail('unexpected guide storage failure'));
  let permissionReads = 0;
  let failOpen = true;
  const requests: string[] = [];
  shell.openExternal = async url => {
    requests.push(url);
    if (failOpen) throw new Error('SYNTHETIC_BROWSER_FAILURE');
  };
  panels = await createPromptWindows(timers, false, schedules, undefined, {
    ...fixture.assistant, tasks, babyGuide: guide,
    pages: { read: target => fixture.controller.readPage(target), save: (target, url) => fixture.controller.savePage(target, url) },
    notificationGuidance: {
      available: () => stage === 'baby',
      read: async () => { permissionReads++; return 'denied'; },
      openSettings: async () => assert.fail('unexpected settings request'),
    },
  });
  const contents = panels.prompt.webContents;
  contents.setBackgroundThrottling(false);
  const run = <T = unknown>(source: string): Promise<T> => contents.executeJavaScript(source);
  const wait = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms));
  const until = async (source: string) => {
    for (let attempt = 0; attempt < 100; attempt++) { if (await run(source)) return; await wait(); }
    throw new Error(`Screen did not settle: ${source}`);
  };
  const click = (selector: string) => run(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const row = '#today-groups [data-guide-target]';
  const button = (label: string, selector = '#egg-guide-actions button') => run(`
    [...document.querySelectorAll(${JSON.stringify(selector)})].find(node => node.textContent === ${JSON.stringify(label)}).click()`);
  const shows = (value: string, selector = '#egg-guide') =>
    until(`(() => { const node = document.querySelector(${JSON.stringify(selector)}); return !!node && !node.hidden && node.textContent.includes(${JSON.stringify(value)}); })()`);
  const fill = (field: string, form: string, text: string) => run(`(() => {
    const input = document.querySelector(${JSON.stringify(field)});
    input.value = ${JSON.stringify(text)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector(${JSON.stringify(form)}).requestSubmit();
  })()`);
  const send = (text: string) => fill('#request', '#timer-form', text);
  const ready = () => until('!document.querySelector("#request").disabled');
  const close = async () => {
    await click('#close');
    for (let attempt = 0; panels.prompt.isVisible() && attempt < 80; attempt++) await wait();
    assert.equal(panels.prompt.isVisible(), false);
  };
  const shot = async (name: string, selector = '#egg-guide') => {
    await run(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'center'})`);
    await wait(75);
    assert.equal(await run('document.documentElement.scrollWidth <= window.innerWidth'), true, name);
    const image = await contents.capturePage();
    assert.equal(image.isEmpty(), false, name);
    writeFileSync(path.join(out, name + '.png'), image.toPNG());
  };
  const stageInMain = () => run("(async () => (await window.onboarding.read())?.step)()");
  try {
    panels.open();
    assert.equal(await stageInMain(), undefined);
    assert.equal(store.read('baby'), null);
    await close();
    stage = 'baby';
    const normal = tasks.ask('오늘 책 읽기 추가해 줘');
    assert.ok(normal?.kind === 'confirm' && tasks.confirm(normal.token).ok);
    const other = tasks.records()[0];
    panels.open(); await shows('아기와 할 일을'); await shot('01-offer');
    assert.equal(permissionReads, 0);
    assert.equal(await run('document.querySelector("#notification-guidance").hidden'), true);
    assert.equal(await run('window.notificationGuidance.read()'), 'unavailable');
    assert.equal(await run('window.notificationGuidance.openSettings()'), false);
    assert.equal(permissionReads, 0);
    await button('안내 시작'); await shows('할 일 체험 시작'); await shot('02-consent');
    await send('오늘 우유 사기 추가해 줘'); await shows('체험 시작을 먼저', '#result');
    assert.equal(tasks.records().length, 1);
    await button('할 일 체험 시작'); await shows('오늘 책 읽기 추가해 줘');
    await shot('16-task-input');
    await send('오늘 오후 3시 우유 사기 추가해 줘'); await shows('알림 요청이 섞여', '#result'); await ready();
    await send('내일 화분에 물 주기 추가해 주세요'); await shows('오늘 할 일을 부탁', '#result'); await ready();
    await send('오늘은 서점에 들렀어요.'); await shows('오늘 할 일 하나를', '#result'); await ready();
    await shot('17-task-input-error', '#result');
    await send('오늘은 제가 안내서를 읽어야 해요.'); await shows('안내서를 읽기', '#task-confirmation');
    assert.equal(tasks.records().length, 1);
    await shot('03-confirm', '#task-confirmation');
    await click('#task-save'); await shows('목록에서 체험 할 일'); await ready();
    const item = tasks.records().find(task => task.id !== other.id)!;
    assert.match(item.id, /^guide-/);
    assert.equal(store.read('baby')?.taskId, item.id);
    const listed = (id: string) => run(`(async () => (await window.onboarding.act('listed', ${JSON.stringify(id)}))?.step)()`);
    assert.equal(await listed(item.id), 'task-list');
    await shot('04-open-list');
    await click('#guide-open-tasks'); await shows('이 할 일을 찾았어요', row); await ready();
    assert.equal(await listed(other.id), 'task-list');
    await until('document.activeElement.matches("#today-groups [data-guide-next]")');
    await shot('05-list', row);
    await button('이 할 일을 찾았어요', row + ' button'); await shows('웹페이지 연결하기');
    await shows('페이지 연결', row); await shot('06-link', row);
    await click(row + ' [data-page-edit]'); await until('document.querySelector("#page-editor").open');
    await shot('18-page-editor', '#page-editor');
    await fill('#page-url', '#page-form', 'file:///synthetic');
    await shows('http:// 또는 https://', '#page-error'); await shot('07-invalid-url', '#page-editor');
    assert.equal(await stageInMain(), 'page-link');
    const url = 'https://example.test/guide';
    await fill('#page-url', '#page-form', url);
    await shows('웹페이지 열기'); await shows('페이지 열기', row);
    assert.equal(tasks.record(item.id)?.pageUrl, url);
    await shot('08-open', row);
    await button('페이지 열기', row + ' button'); await shows('페이지를 열지 못했어요', row);
    assert.equal(await stageInMain(), 'page-open');
    assert.equal(await run("(async () => (await window.onboarding.act('seen'))?.step)()"), 'page-open');
    await shot('09-open-failed', row);
    failOpen = false;
    await button('페이지 열기', row + ' button'); await shows('페이지가 열렸어요', row);
    assert.deepEqual(requests, [url, url]);
    await shot('10-browser-confirm', row);
    await button('페이지가 열렸어요', row + ' button'); await shows('체험 할 일 완료하기');
    assert.equal(tasks.record(item.id)?.status, 'pending');
    await button('나중에 이어하기'); await until('document.querySelector("#egg-guide").hidden');
    assert.equal(await run('document.querySelector("#notification-guidance").hidden'), true);
    assert.equal(permissionReads, 0);
    await shot('19-paused', '#request-heading');
    await close();
    assert.equal(store.read('baby')?.step, 'task-complete');
    const tomorrow = new Date(now());
    tomorrow.setDate(tomorrow.getDate() + 1);
    const moved = tasks.prepare(item.id, 'move', taskDate(tomorrow.getTime()));
    assert.ok(moved.kind === 'confirm' && tasks.confirm(moved.token).ok);
    panels.openGuide('baby'); await shows('체험 할 일 완료하기');
    panels.prompt.setContentSize(380, 460);
    await shot('11-resume-narrow');
    await click('#guide-open-tasks'); await shows('완료', row); await ready();
    await shot('12-complete', row);
    await button('완료', row + ' button'); await shows('아기 안내를 마쳤어요'); await ready();
    await shows('할 일 · 완료', `[data-today="task:${item.id}"]`);
    assert.equal(tasks.record(item.id)?.status, 'done');
    assert.deepEqual(tasks.record(other.id), other);
    await shot('13-finished');
    await shot('20-done-row', `[data-today="task:${item.id}"]`);
    await button('안내 다시 보기'); await shows('할 일 체험 시작');
    await button('할 일 체험 시작'); await shows('오늘 책 읽기 추가해 줘');
    await send('오늘 노트 정리 추가해줘'); await shows('노트 정리', '#task-confirmation');
    await click('#task-save'); await shows('목록에서 체험 할 일'); await ready();
    const leftover = store.read('baby')?.taskId;
    assert.ok(leftover && leftover !== item.id);
    await button('안내 건너뛰기'); await shows('체험 할 일 취소'); await shot('14-skip-cleanup');
    await button('체험 할 일 취소'); await shows('아기 안내를 건너뛰었어요'); await shot('15-skipped');
    assert.equal(tasks.record(leftover)?.status, 'cancelled');
    assert.deepEqual(tasks.record(other.id), other);
    assert.equal(store.read('egg'), null);
    assert.equal(timers.records().length + schedules.records().length, 0);
    console.log('PASS: stage selection, natural task input, exact list, page validation and retry, browser confirmation, resume, completion, skip cleanup');
  } finally {
    panels.dispose(); fixture.dispose(); timers.dispose(); schedules.dispose(); tasks.dispose();
  }
  clearTimeout(timeout);
  app.quit();
}).catch(error => {
  console.error(error);
  clearTimeout(timeout);
  app.exit(1);
});
