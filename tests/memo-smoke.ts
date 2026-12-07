import assert from 'node:assert/strict';
import { app } from 'electron';
import { existsSync, mkdtempSync, rmSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { TimerRepository } from '../src/storage/timer-repository';
import { TimerService } from '../src/assistant/timer';
import { ScheduleRepository } from '../src/storage/schedule-repository';
import { ReminderService } from '../src/assistant/reminders';
import { MemoService } from '../src/assistant/memos';
import { memoDatabasePath } from '../src/storage/memo-repository';
import { createAssistantFixture } from './assistant-fixture';
import { createPromptWindows, UNKNOWN_REQUEST_HINT } from '../src/main/prompt-window';

// The child's 「기억해 줘」 board (D-091 ②) on the real input page, in a hidden window: nothing is shown or focused.
const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-memo-screen-'));
app.setPath('userData', directory); app.on('window-all-closed', () => {});
app.on('quit', () => { try { rmSync(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); } catch { console.warn('fixture retained'); } });
process.on('uncaughtException', error => { console.error(error); app.exit(1); });
const timeout = setTimeout(() => app.exit(2), 45000);
app.whenReady().then(async () => {
  app.dock?.hide();
  let now = new Date(2026, 9, 28, 10).getTime();
  const stage = { child: true };
  const reports: string[] = [];
  let panels: Awaited<ReturnType<typeof createPromptWindows>>;
  const timers = new TimerService(new TimerRepository(directory), { wall: () => now, monotonic: () => now }, report => report('failed'), () => panels?.refresh());
  const schedules = new ReminderService(new ScheduleRepository(directory), () => now, (_row, report) => report('failed'), () => panels?.refresh(), { child: () => stage.child });
  let memos = new MemoService(directory, () => now, () => stage.child, code => reports.push(code));
  const fixture = createAssistantFixture(directory, timers, schedules, () => now, () => panels?.refresh());
  // The window asks through this indirection so the restart below swaps the service like an app restart would.
  panels = await createPromptWindows(timers, false, schedules, undefined, { ...fixture.assistant, memos: {
    ask: text => memos.ask(text), confirm: token => memos.confirm(token), remove: id => memos.remove(id), discard: () => memos.discard() } });
  await fixture.loadCard();
  let visible = false;
  panels.prompt.show = () => { visible = true; }; panels.prompt.hide = () => { visible = false; };
  panels.prompt.focus = () => {}; panels.prompt.isVisible = () => visible; panels.prompt.isFocused = () => false;
  panels.prompt.webContents.setBackgroundThrottling(false);
  // Memo words must never reach a console line, from the page or the main process.
  const consoleLines: string[] = [];
  panels.prompt.webContents.on('console-message', (event: unknown, _level?: unknown, legacy?: unknown) => {
    consoleLines.push(String((event as { message?: string }).message ?? legacy ?? ''));
  });
  const run = (code: string) => panels.prompt.webContents.executeJavaScript(code);
  const settle = () => run('new Promise(resolve => { const tick = () => document.querySelector("#timer-form").getAttribute("aria-busy") === "true" ? setTimeout(tick, 20) : setTimeout(resolve, 80); setTimeout(tick, 30); })');
  const say = async (text: string) => {
    await run(`(() => { const el=document.querySelector('#request'); el.value=${JSON.stringify(text)}; el.dispatchEvent(new Event('input',{bubbles:true})); document.querySelector('#timer-form').requestSubmit(); })()`);
    await settle();
    return run('document.querySelector("#result").textContent') as Promise<string>;
  };
  const shown = (selector: string) => run(`!document.querySelector(${JSON.stringify(selector)}).hidden`) as Promise<boolean>;
  const items = () => run('[...document.querySelectorAll("#memo-items li > span:first-child")].map(s=>s.textContent)') as Promise<string[]>;
  const output = path.resolve('.local/memo-screens'); mkdirSync(output, { recursive: true });
  const shot = async (name: string, selector = '#timer-form') => {
    await run(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'start'})`); await settle();
    writeFileSync(path.join(output, name), (await panels.prompt.webContents.capturePage()).toPNG());
  };
  panels.open(); await settle();
  // The console listener really receives page lines (so the check at the end is not empty by accident).
  await run("console.log('console-probe')"); await settle();
  assert.ok(consoleLines.includes('console-probe'), 'console lines are captured');

  // 1. 「기억해 줘」 shows a card first; nothing (not even the file) exists until 기억하기.
  assert.match(await say('주차 B2 기억해 줘'), /「기억하기」를 눌러 주세요/);
  assert.equal(await run('document.querySelector("#memo-title").textContent'), '이 내용을 기억할까요?');
  assert.equal(await shown('#memo-confirmation'), true);
  assert.equal(await run('document.querySelector("#memo-text").textContent'), '주차 B2');
  assert.equal(await run('document.activeElement.id'), 'memo-save');
  assert.equal(existsSync(memoDatabasePath(directory)), false);
  await shot('1-confirm.png');
  await run('document.querySelector("#memo-save").click()'); await settle();
  assert.match(await run('document.querySelector("#result").textContent'), /^기억했어요/);
  assert.equal(await shown('#memo-confirmation'), false); assert.equal(await run('document.querySelector("#request").value'), '');
  assert.equal(existsSync(memoDatabasePath(directory)), true);
  await shot('2-saved.png');
  now += 60_000; await say('우산은 회사 사물함 기억해 줘'); await run('document.querySelector("#memo-save").click()'); await settle();
  // 수정하기 keeps the sentence and stores nothing.
  now += 60_000; await say('자전거 열쇠 신발장 기억해 줘'); await run('document.querySelector("#memo-edit").click()'); await settle();
  assert.equal(await shown('#memo-confirmation'), false); assert.equal(await run('document.querySelector("#request").value'), '자전거 열쇠 신발장 기억해 줘');

  // 2. A recall question shows the overlapping memo, without delete buttons.
  assert.match(await say('주차 어디였지?'), /기억한 것 중에 이게 있어요/);
  assert.equal(await shown('#memo-results'), true); assert.deepEqual(await items(), ['주차 B2']);
  assert.equal(await run('document.querySelector("#memo-results-title").textContent'), '찾은 것');
  assert.equal(await run('document.querySelectorAll("#memo-items button").length'), 0);
  await shot('3-found.png');
  assert.match(await say('자전거 어디 뒀지?'), /겹치는 말이 있는 게 없어요/);
  assert.equal(await shown('#memo-results'), false);

  // 3. The list, newest first; deleting needs a second press and can be called off.
  assert.match(await say('기억한 것 보여 줘'), /기억한 것 2개예요/);
  assert.deepEqual(await items(), ['우산은 회사 사물함', '주차 B2']);
  await shot('4-list.png');
  panels.prompt.setSize(380, 610); await settle();
  assert.equal(await run(`(() => [...document.querySelectorAll('#memo-items button')].every(b => { const r=b.getBoundingClientRect(); return r.width>0 && r.right<=innerWidth; }) && document.documentElement.scrollWidth<=innerWidth)()`), true);
  await shot('4b-list-narrow.png', '#memo-results');
  panels.prompt.setSize(460, 610); await settle();
  await run('document.querySelector("#memo-items li .actions button").click()'); await settle();
  assert.match(await run('document.querySelector("#memo-items li .actions").textContent'), /이 메모를 지울까요\? 되돌릴 수 없어요\./);
  await shot('5-delete-confirm.png', '#memo-results');
  await run('[...document.querySelectorAll("#memo-items li .actions button")].find(b=>b.textContent==="그대로 두기").click()'); await settle();
  assert.equal(await run('document.querySelector("#memo-items li .actions").textContent'), '지우기');
  await run('document.querySelector("#memo-items li .actions button").click()'); await settle();
  await run('document.querySelector("[data-memo-delete]").click()'); await settle();
  assert.match(await run('document.querySelector("#result").textContent'), /지웠어요\. 남은 것 1개예요/);
  assert.deepEqual(await items(), ['주차 B2']);
  assert.equal(readFileSync(memoDatabasePath(directory)).includes(Buffer.from('우산은 회사 사물함')), false, 'the deleted words are gone from the file');
  await shot('6-after-delete.png', '#memo-results');

  // 4. Passwords and the like are never kept; a date or time keeps a sentence a schedule.
  assert.match(await say('와이파이 비밀번호 1234 기억해 줘'), /^비밀번호 같은 내용은 기억하지 않아요/);
  assert.equal(await shown('#memo-confirmation'), false);
  assert.equal(await run('document.querySelector("#result").dataset.tone'), 'info');
  await shot('7-sensitive.png');
  assert.match(await say('내일 오후 3시 회의 기억해 줘'), /날짜·시각·내용을 확인한 뒤 등록해 주세요/);
  assert.equal(await shown('#schedule-confirmation'), true); assert.equal(await shown('#memo-confirmation'), false);
  await run('document.querySelector("#schedule-edit").click()'); await settle();

  // 5. After a restart the memo is still there.
  memos.dispose(); memos = new MemoService(directory, () => now, () => stage.child, code => reports.push(code));
  await say('주차 기억해?');
  assert.deepEqual(await items(), ['주차 B2']);

  // 6. The baby keeps today's answer for these sentences, and the board stays as it was.
  stage.child = false;
  assert.equal(await say('주차 B2 기억해 줘'), UNKNOWN_REQUEST_HINT);
  assert.equal(await shown('#memo-confirmation'), false);
  assert.equal(await say('기억한 것 보여 줘'), UNKNOWN_REQUEST_HINT);
  await shot('8-baby.png');
  stage.child = true;
  assert.deepEqual(reports, []);
  assert.ok(consoleLines.every(line => !/주차|우산|자전거|비밀번호/.test(line)), 'no memo words in console output');
  memos.dispose();
  console.log('PASS: child memo card before storing, recall overlap, list and two-step delete, sensitive refusal, schedule wins with a time, restart, baby unchanged, no words in console');
  console.log(`SCREENSHOTS:${output}`);
  clearTimeout(timeout); app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
