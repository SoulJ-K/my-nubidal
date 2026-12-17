import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { app, shell } from 'electron';
import { ReminderService } from '../src/assistant/reminders';
import { TaskService } from '../src/assistant/tasks';
import { TimerService } from '../src/assistant/timer';
import { createPromptWindows } from '../src/main/prompt-window';
import { ScheduleRepository } from '../src/storage/schedule-repository';
import { TaskRepository } from '../src/storage/task-repository';
import { TimerRepository } from '../src/storage/timer-repository';
import { createAssistantFixture } from './assistant-fixture';

const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-page-screen-'));
app.setPath('userData', directory);
app.on('window-all-closed', () => {});
app.on('quit', () => rmSync(directory, { recursive: true, force: true, maxRetries: 3 }));
const timeout = setTimeout(() => app.exit(2), 45000);

app.whenReady().then(async () => {
  app.dock?.hide();
  const out = path.resolve('out/page-link-screens');
  mkdirSync(out, { recursive: true });
  let now = new Date(2026, 10, 18, 10).getTime();
  let stage: 'egg' | 'baby' = 'baby';
  const sent: string[] = [];
  let failOpen = false;
  shell.openExternal = async url => {
    sent.push(url);
    if (failOpen) throw new Error('SYNTHETIC_BROWSER_FAILURE');
  };
  let panels: Awaited<ReturnType<typeof createPromptWindows>>;
  const refresh = () => panels?.refresh();
  const timers = new TimerService(new TimerRepository(directory), { wall: () => now, monotonic: () => now }, report => report('unsupported'), refresh);
  const schedules = new ReminderService(new ScheduleRepository(directory), () => now, undefined, refresh);
  const tasks = new TaskService(directory, () => now, () => stage === 'baby');
  const fixture = createAssistantFixture(directory, timers, schedules, () => now, refresh, () => stage);
  const controller = fixture.controller;
  controller.useTasks(tasks);
  panels = await createPromptWindows(timers, false, schedules, undefined, {
    ...fixture.assistant, tasks, pages: {
      read: target => controller.readPage(target),
      save: (target, url, autoOpen) => controller.savePage(target, url, autoOpen),
    },
  });
  await fixture.loadCard();
  const contents = panels.prompt.webContents;
  contents.setBackgroundThrottling(false);
  panels.prompt.show = () => {};
  panels.prompt.focus = () => {};
  panels.prompt.isVisible = () => true;
  const run = <T = unknown>(source: string): Promise<T> => contents.executeJavaScript(source);
  const pause = () => new Promise(resolve => setTimeout(resolve, 30));
  const until = async (source: string) => {
    for (let i = 0; i < 100; i++) { if (await run(source)) return; await pause(); }
    throw new Error(`Screen did not settle: ${source}`);
  };
  const shot = async (name: string, selector: string) => {
    await run(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'center'});`);
    await pause();
    writeFileSync(path.join(out, name + '.png'), (await contents.capturePage()).toPNG());
  };
  const click = (selector: string) => run(`document.querySelector(${JSON.stringify(selector)}).click();`);
  const editor = 'document.querySelector("#page-editor").open';
  const save = async (value: string) => {
    await run(`(() => { const field=document.querySelector('#page-url'); field.value=${JSON.stringify(value)};
      field.dispatchEvent(new Event('input')); document.querySelector('#page-form').requestSubmit(); })()`);
  };
  const say = async (sentence: string) => {
    await run(`(() => { const field=document.querySelector('#request'); field.value=${JSON.stringify(sentence)};
      field.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('#timer-form').requestSubmit(); })()`);
    await until('!document.querySelector("#request").disabled && !document.querySelector("#today-summary").hidden');
  };
  const addTask = (sentence: string) => {
    const reply = tasks.ask(sentence);
    assert.ok(reply?.kind === 'confirm' && tasks.confirm(reply.token).ok);
  };
  addTask('오늘 표 확인 추가해 줘');
  const task = tasks.records()[0];
  now = new Date(2026, 10, 19, 10).getTime();
  addTask('나 오늘 안내서 수정해야 해');
  const current = tasks.records().find(row => row.id !== task.id)!;
  assert.ok(schedules.preview('one', '오후 1시 서류 확인 알람').ok);
  assert.ok(schedules.confirm('one').ok);
  assert.ok(schedules.preview('series', '매일 오후 2시 업무 확인 리마인더').ok);
  assert.ok(schedules.confirm('series').ok);
  const repeat = schedules.views().find(row => row.recurrence)!;
  const row = (target: string) => `[data-today="${target}"]`;
  const edit = (target: string) => `[data-page-edit="${target}"]`;
  const currentKey = `task:${current.id}`, overdueKey = `task:${task.id}`;
  const linked = (selector: string) => `${selector} .page-actions button:first-child`;
  const url = 'https://example.test/notes?fixture=1#sheet';

  panels.open();
  await until(`!!document.querySelector('#timers ${edit('alarm:one')}')`);
  await shot('01-schedule-unlinked', '#timers');
  const invoke = (call: string) => run<{ok: boolean}>(`window.pagePanel.${call}`);
  assert.equal((await invoke("open({kind:'alarm',id:'missing'})")).ok, false);
  assert.equal((await invoke("open({kind:'alarm',id:'one'})")).ok, false);
  assert.equal((await invoke("save({kind:'alarm',id:'one'},'file:///tmp/synthetic')")).ok, false);
  assert.deepEqual(sent, []);
  await assert.rejects(fixture.card.webContents.executeJavaScript("window.pagePanel.open({kind:'alarm',id:'one'})"));

  await click(`#timers ${edit('alarm:one')}`);
  await until(editor);
  await shot('02-add-editor', '#page-editor');
  assert.equal(await run('document.querySelector("#page-scope").hidden'), true);
  await run("document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))");
  await until(`!${editor} && document.activeElement.dataset.pageEdit === 'alarm:one'`);
  await click(`#timers ${edit('alarm:one')}`);
  await until(editor);
  await save('file:///tmp/synthetic');
  await until('document.querySelector("#page-url").getAttribute("aria-invalid") === "true"');
  await shot('03-invalid-address', '#page-editor');
  await save(url);
  await until(`!${editor}`);
  assert.deepEqual(sent, [], 'saving must never open the browser');
  await until("document.querySelector('#timers .page-actions button').textContent === '페이지 열기'");
  await shot('04-schedule-linked', '#timers');
  await click(linked('#timers article:first-child'));
  await until('document.querySelector("#timers .page-status").textContent.includes("기본 브라우저에")');
  await shot('16-browser-handoff', '#timers');
  assert.deepEqual(sent, [url]);
  assert.equal(schedules.records().find(item => item.id === 'one')?.status, 'pending');

  failOpen = true;
  await click(linked('#timers article:first-child'));
  await until('document.querySelector("#timers .page-status").dataset.error === "true"');
  await shot('05-browser-open-error', '#timers');
  failOpen = false;
  await click(`#timers ${edit(`reminder:${repeat.id}`)}`);
  await until(editor);
  assert.equal(await run('document.querySelector("#page-scope").hidden'), false);
  assert.equal(await run('document.querySelector("#page-auto-open").checked'), true);
  await click('#page-auto-open');
  await shot('06-repeat-editor', '#page-editor');
  await save('http://example.test/repeat');
  await until(`!${editor}`);
  await click(`#timers ${edit(`reminder:${repeat.id}`)}`);
  await until(editor);
  assert.equal(await run('document.querySelector("#page-auto-open").checked'), false);
  await click('#page-close');

  for (const question of ['오늘은 스케줄 좀 보여줘?', '오늘 뭐 해야 돼?', '오늘은 할 일 목록']) {
    await say(question);
    await until(`!!document.querySelector('#today-summary ${edit(currentKey)}')`);
  }
  assert.equal(await run('document.querySelector("#today-groups").textContent.includes("이전 날짜의 남은 할 일")'), true);
  await shot('07-today-and-overdue', '#today-summary');
  await click(`${row(currentKey)} ${edit(currentKey)}`);
  await until(editor);
  const update = TaskRepository.prototype.update;
  try {
    TaskRepository.prototype.update = () => { throw new Error('SYNTHETIC_DB_FAILURE'); };
    await save(url);
    await until('document.querySelector("#page-error").textContent.includes("저장하지 못")');
    await shot('08-storage-error', '#page-editor');
  } finally { TaskRepository.prototype.update = update; }
  await save(url);
  await until(`!${editor}`);
  await until(`document.querySelector('${linked(row(currentKey))}').textContent === '페이지 열기'`);
  await shot('09-task-linked', row(currentKey));
  const complete = `${row(currentKey)} .task-actions button:first-child`;
  await click(complete);
  await until(`document.querySelector('${row(currentKey)}').textContent.includes('할 일 · 완료')`);
  assert.equal(await run(`document.querySelector('${linked(row(currentKey))}').textContent`), '페이지 열기');
  assert.equal(tasks.records().find(item => item.id === current.id)?.status, 'done');
  await shot('10-completed-task', row(currentKey));

  // Address changes keep one link and use the item ID even when the same link is visible in two lists.
  await click(`${row(currentKey)} ${edit(currentKey)}`);
  await until(editor);
  assert.equal(await run('document.querySelector("#page-url").value'), url);
  panels.prompt.setSize(380, 460);
  await shot('11-narrow-edit-and-unlink', '#page-editor');
  assert.equal(await run('document.querySelector("#page-editor").scrollWidth <= document.querySelector("#page-editor").clientWidth'), true);
  await save('https://example.test/replacement');
  await until(`!${editor}`);
  await click(`${row(currentKey)} ${edit(currentKey)}`);
  await until(editor);
  assert.equal(await run('document.querySelector("#page-url").value'), 'https://example.test/replacement');
  await click('#page-remove');
  await until(`!${editor}`);
  await until(`document.querySelector('${row(currentKey)} ${edit(currentKey)}').textContent === '페이지 연결'`);
  assert.equal((await invoke(`open({kind:'task',id:${JSON.stringify(current.id)}})`)).ok, false);
  await shot('12-link-removed', row(currentKey));

  await click(`${row(overdueKey)} ${edit(overdueKey)}`);
  await until(editor);
  await save(url);
  await until(`!${editor}`);
  await shot('13-overdue-linked', row(overdueKey));

  now = new Date(2026, 10, 19, 13).getTime();
  schedules.tick();
  await until(`!!document.querySelector('#schedules ${edit('alarm:one')}')`);
  await shot('14-due-schedule', '#schedules');
  assert.ok((await controller.action({ type: 'done', kind: 'alarm', id: 'one', round: 0 })).ok);
  await until("document.querySelector('[data-today=\"alarm:one\"]')?.textContent.includes('했어요')");
  assert.equal(await run(`document.querySelector('${linked(row('alarm:one'))}').textContent`), '페이지 열기');
  await shot('15-completed-schedule', row('alarm:one'));
  const pageUrl = ScheduleRepository.prototype.pageUrl;
  try {
    ScheduleRepository.prototype.pageUrl = () => { throw new Error('SYNTHETIC_READ_FAILURE'); };
    await click(`${row('alarm:one')} ${edit('alarm:one')}`);
    await until(`document.querySelector('${row('alarm:one')} .page-status').textContent.includes('읽지 못')`);
    await shot('17-link-read-error', row('alarm:one'));
  } finally { ScheduleRepository.prototype.pageUrl = pageUrl; }

  stage = 'egg';
  refresh();
  assert.equal((await invoke("open({kind:'alarm',id:'one'})")).ok, false);
  assert.deepEqual(sent, [url, url]);
  clearTimeout(timeout);
  panels.dispose(); fixture.dispose(); timers.dispose(); schedules.dispose(); tasks.dispose();
  console.log('PASS page link controls, stored-only browser handoff, errors, repeat scope, completion and narrow layout');
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
