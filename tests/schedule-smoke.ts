import assert from 'node:assert/strict';
import { app, BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { TimerRepository } from '../src/storage/timer-repository';
import { TimerService } from '../src/assistant/timer';
import { ScheduleRepository } from '../src/storage/schedule-repository';
import { ReminderService } from '../src/assistant/reminders';
import { AppleCalendarService } from '../src/assistant/apple-calendar';
import { OnDeviceInterpretation } from '../src/assistant/on-device-interpretation';
import type { CalendarEvent, CalendarResult, CalendarTarget } from '../src/shared/apple-calendar';
import { createAssistantFixture } from './assistant-fixture';
import { createPromptWindows } from '../src/main/prompt-window';
import { TODAY_QUESTION_HINT } from '../src/assistant/today-summary';
import { assertKeepsFocus } from './focus-check';

const directory = mkdtempSync(path.join(tmpdir(),'jarvis-schedule-smoke-'));
app.setPath('userData',directory); app.on('window-all-closed',() => {});
const timeout = setTimeout(() => app.exit(2),35000);
app.whenReady().then(async () => {
  app.dock?.hide();
  let now = new Date(2026,8,26,9).getTime();
  let panels: Awaited<ReturnType<typeof createPromptWindows>>;
  const timer = new TimerService(new TimerRepository(directory),{wall:() => now,monotonic:() => now}, report => report('failed'),() => panels?.refresh());
  const scheduleStore = new ScheduleRepository(directory);
  let child = false;
  let offerCalendarIntroduction = false;
  const schedules = new ReminderService(scheduleStore,() => now, (_row,report) => report('failed'),() => panels?.refresh(),
    { child: () => child });
  const target: CalendarTarget = { provider: 'icloud', id: 'test-calendar', sourceId: 'test-account', name: '시험 캘린더', source: 'iCloud' };
  const calendarWrites: CalendarEvent[] = [];
  let calendarResult: CalendarResult = 'saved';
  const calendar = new AppleCalendarService(directory, { icloud: {
    list: async () => [target],
    save: async ({ event }) => { calendarWrites.push(event); return calendarResult; },
  } }, (key, event) => event.kind === 'timed' && schedules.records().some(row =>
    `schedule-${row.id}` === key && row.dueAt === event.at && row.content === event.title));
  const register = ipcMain.handle.bind(ipcMain);
  let previewHandler!: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown;
  let previewEvent!: IpcMainInvokeEvent;
  let previewRequests = 0;
  let todayAsk!: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown;
  ipcMain.handle = (channel,listener) => {
    if (channel === 'today:ask') todayAsk = listener;
    if (channel === 'schedule:preview') { previewHandler = listener; register(channel,(event,...args) => { previewEvent = event; previewRequests++; return listener(event,...args); }); }
    else register(channel,listener);
  };
  const fixture = createAssistantFixture(directory, timer, schedules, () => now, () => panels?.refresh());
  panels = await createPromptWindows(timer,true,schedules,undefined,{
    ...fixture.assistant, appleCalendar: { service: calendar, available: () => true, child: () => offerCalendarIntroduction },
    ai: { toggle: () => null, interpreter: new OnDeviceInterpretation({
      available: async () => true,
      interpret: async text => text === '낼 오후 3시에 책 반납하라고 해'
        ? { status: 'ok', kind: 'schedule', normalized: '내일 오후 3시 책 반납 리마인더', ask: '' }
        : { status: 'error' },
    }, () => true, () => {}) },
  });
  await fixture.loadCard(); ipcMain.handle = register;
  const run = (code: string) => panels.prompt.webContents.executeJavaScript(code);
  // Wait until the form is no longer busy (the readers behind a submit are asynchronous IPC calls), then a short beat.
  const settle = () => run('new Promise(resolve => { const tick = () => document.querySelector("#timer-form").getAttribute("aria-busy") === "true" ? setTimeout(tick, 20) : setTimeout(resolve, 80); setTimeout(tick, 30); })');
  const input = (text: string) => run(`(() => { const el=document.querySelector('#request'); el.value=${JSON.stringify(text)}; el.dispatchEvent(new Event('input')); document.querySelector('#timer-form').requestSubmit(); })()`);
  panels.open(); await settle();
  // Only the request is visible until a separate confirmation or page editor is opened.
  assert.deepEqual(await run('Array.from(document.querySelectorAll("input")).filter(node=>node.getClientRects().length).map(node=>node.id)'), ['request']);
  assert.deepEqual(await run('Array.from(document.querySelectorAll("form")).filter(node=>node.getClientRects().length).map(node=>node.id)'), ['timer-form']);
  assert.match(await run('document.querySelector("#hint").textContent'),/오늘 뭐 있어\?/,'the input hint introduces the today question');
  // Result card (D-077): right under the buttons, plain while idle, a tinted box for results and errors.
  assert.equal(await run('document.querySelector("#timer-form").lastElementChild.className + " > " + document.querySelector("#timer-form").nextElementSibling.id'),'actions > result','the result sits right after the buttons');
  assert.equal(await run('document.querySelector("#result").dataset.tone'),'idle');
  assert.equal(await run('getComputedStyle(document.querySelector("#result")).backgroundColor'),'rgba(0, 0, 0, 0)','the idle tip has no box');
  // Today question on an empty day: the result line answers alone, no empty card, no schedule preview (D-076/D-077).
  await input('오늘 일정'); await settle();
  assert.equal(await run('document.querySelector("#today-summary").hidden'),true,'an empty day shows no card');
  assert.equal(await run('document.querySelector("#result").textContent'),'오늘 남은 일정이 없어요.');
  assert.equal(await run('document.querySelector("#result").dataset.tone'),'done');
  assert.notEqual(await run('getComputedStyle(document.querySelector("#result")).backgroundColor'),'rgba(0, 0, 0, 0)','a result gets the soft box');
  assert.equal(previewRequests,0,'a today question never becomes a schedule preview');
  await input(''); await settle();
  assert.match(await run('document.querySelector("#result").textContent'),/내용을 적어/);
  assert.equal(await run('document.querySelector("#result").dataset.tone'),'error');
  await input('이해하지 못하는 요청'); await settle();
  assert.match(await run('document.querySelector("#result").textContent'), /아직 못 알아듣는 말/, 'an unknown sentence gets the what-I-can-read hint, not a timer-format error (2026-10-28)');
  assert.equal(schedules.views().length,0); assert.equal(timer.views().length,0);
  assert.equal(await run('document.querySelector("#request").getAttribute("aria-invalid")'),'true');
  // Editing a preview must invalidate its server-side draft, even when switching to a timer.
  await input('내일 오전 7시 알람'); await settle();
  const staleId = await run('window.schedulePanel.preview("stale-preview", "내일 오전 7시 알람").then(r => r.draft.id)');
  await input('5분 타이머'); await settle();
  assert.equal((await run(`window.schedulePanel.confirm(${JSON.stringify(staleId)})`)).ok,false);
  assert.equal(await run('document.querySelector("#schedule-confirmation").hidden'),true);
  assert.equal(timer.views().length,1); assert.equal(schedules.views().length,0);
  await run(`Array.from(document.querySelectorAll('#timers button')).find(button => button.textContent === '취소').click()`); await settle();
  assert.equal(timer.views().length,0,'select cancellation by label, not the new pause button');
  await input('내일 3시 알람'); await settle();
  assert.match(await run('document.querySelector("#result").textContent'),/오전·오후/);
  assert.equal(await run('document.querySelector("#result").dataset.tone'),'info','an AM/PM question is guidance, not an error');
  assert.equal(schedules.views().length,0);
  assert.equal(await run('document.querySelector("#request").value'), '내일 3시 알람');
  assert.equal(await run('document.querySelectorAll("#schedule-choices button").length'), 2);
  await run('document.querySelectorAll("#schedule-choices button")[1].click()'); await settle();
  assert.equal(schedules.views().length, 0, 'choosing PM only previews and cannot store');
  assert.equal(await run('document.querySelector("#schedule-clarification").hidden'), true);
  assert.match(await run('document.querySelector("#schedule-summary").textContent'), /2026-09-27 15:00/);
  assert.equal(await run('document.querySelector("#result").dataset.tone'),'info','a preview waiting for confirmation shows no done check');
  await run('document.querySelector("#schedule-confirm").click()'); await settle();
  assert.equal(schedules.views().length, 1);
  await run(`Array.from(document.querySelectorAll('#timers button')).find(button => button.textContent === '취소').click()`); await settle();
  assert.equal(schedules.views().length, 0);
  now = new Date(2026,8,26,14).getTime();
  for (const request of ['오늘 여섯시 반에 퇴실체크 알람해줘', '오늘 18:30분에 퇴실체크 알람해줘']) {
    await input(request); await settle();
    assert.match(await run('document.querySelector("#schedule-summary").textContent'), /2026-09-26 18:30/);
    assert.match(await run('document.querySelector("#schedule-summary").textContent'), /퇴실체크/);
    assert.equal(schedules.views().length, 0);
  }
  now = new Date(2026,8,26,9).getTime();
  await run('document.querySelector("#request").dispatchEvent(new Event("input"))');
  const previewsBeforeComposition = previewRequests;
  await run(`(() => { const el=document.querySelector('#request'); el.value='오늘 10:00 알람';
    el.dispatchEvent(new CompositionEvent('compositionstart'));
    el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true,cancelable:true}));
    document.querySelector('#timer-form').requestSubmit(); })()`);
  assert.equal(await run('document.querySelector("#schedule-confirmation").hidden'),true);
  assert.equal(previewRequests,previewsBeforeComposition,'composition must not preview unfinished text');
  await run(`document.querySelector('#request').dispatchEvent(new CompositionEvent('compositionend'));`);
  await settle();
  assert.equal(await run('document.querySelector("#schedule-confirmation").hidden'),false);
  assert.equal(previewRequests,previewsBeforeComposition+1,'composition Enter previews once after commit');
  assert.equal(schedules.views().length,0,'IME submission still needs explicit confirmation before storage');
  await run('document.querySelector("#schedule-edit").click()');
  await run('new Promise(resolve => setTimeout(resolve,120))');
  await input('오늘 10:00 리마인더 서류 확인'); await settle();
  assert.equal(schedules.views().length,0);
  assert.equal(await run('document.activeElement.id'),'schedule-confirm');
  assert.match(await run('document.querySelector("#schedule-summary").textContent'),/2026-09-26 10:00/);
  assert.match(await run('document.querySelector("#schedule-summary").textContent'),/서류 확인/);
  // Repeated submissions cannot register anything before explicit confirmation.
  await run('document.querySelector("#timer-form").requestSubmit(); document.querySelector("#timer-form").requestSubmit()'); await settle();
  assert.equal(schedules.views().length,0);
  const previewImage = path.join(tmpdir(),'jarvis-schedule-confirmation.png');
  await run('document.querySelector("#schedule-confirmation").scrollIntoView({block:"center"})');
  await settle();
  writeFileSync(previewImage,(await panels.prompt.webContents.capturePage()).toPNG());
  assert.throws(() => previewHandler(previewEvent,'bad','내일 10:00 알람','extra'),/PROMPT_REQUEST_DENIED/);
  await assert.rejects(async () => previewHandler(previewEvent,{},'내일 10:00 알람'),/SCHEDULE_ACTION_FAILED/);
  // A failed write retains the input and confirmation for a safe retry.
  const originalInsert = scheduleStore.insert.bind(scheduleStore);
  scheduleStore.insert = () => { throw new Error('simulated write failure'); };
  await run('document.querySelector("#schedule-confirm").click()'); await settle();
  assert.equal(schedules.views().length,0);
  assert.equal(await run('document.querySelector("#request").value'),'오늘 10:00 리마인더 서류 확인');
  assert.equal(await run('document.querySelector("#schedule-confirmation").hidden'),false);
  scheduleStore.insert = originalInsert;
  await run('document.querySelector("#schedule-confirm").click(); document.querySelector("#schedule-confirm").click()'); await settle();
  assert.equal(schedules.views().length,1);
  const firstId = schedules.views()[0].id;
  assert.equal((await run(`window.schedulePanel.confirm(${JSON.stringify(firstId)})`)).ok,true);
  assert.equal(schedules.views().length,1);
  assert.equal(await run('typeof require'),'undefined');
  // Untrusted windows and the notice cannot register/cancel/acknowledge schedules.
  const foreign = new BrowserWindow({show:false,webPreferences:{preload:path.join(__dirname,'../src/preload/prompt.js'),sandbox:true,contextIsolation:true,nodeIntegration:false}});
  await foreign.loadFile(path.join(__dirname,'../src/renderer/prompt.html'));
  assert.equal(await foreign.webContents.executeJavaScript("window.schedulePanel.preview('x','오늘 10:00 알람').then(()=>false,()=>true)"),true);
  for (const method of ['confirm','cancel','acknowledge']) assert.equal(await panels.notice.webContents.executeJavaScript(`window.schedulePanel.${method}('x').then(()=>false,()=>true)`),true);
  assert.equal(await foreign.webContents.executeJavaScript("window.assistantPanel.action({type:'cancel',kind:'reminder',id:'x'}).then(()=>false,()=>true)"),true);
  assert.equal(await panels.notice.webContents.executeJavaScript("window.assistantPanel.read().then(()=>false,()=>true)"),true);
  assert.equal(await fixture.card.webContents.executeJavaScript("window.assistantPanel.action({type:'ack',kind:'reminder',id:'x'}).then(()=>false,()=>true)"),true);
  foreign.destroy();
  // Editing clears the previous server-side preview, closing never cancels a committed row.
  await input('내일 11:00 알람'); await settle();
  await run('document.querySelector("#schedule-edit").click()'); await settle();
  assert.equal(await run('document.querySelector("#schedule-confirmation").hidden'),true);
  await run('window.timerPanel.close()'); await settle(); assert.equal(schedules.views().length,1);
  assert.equal(await run('document.querySelector("#request").value'),'');
  // A late deadline keeps failure detail in the inbox without opening an automatic app notice.
  const typing = new BrowserWindow({show:true,width:300,height:150}); await typing.loadURL('data:text/html,<input autofocus>');
  await assertKeepsFocus(typing, async () => { now += 3605000; schedules.tick(); await settle(); });
  assert.equal(panels.prompt.isVisible(),false); assert.equal(panels.notice.isVisible(),false);
  assert.equal(schedules.views()[0].appDisplayed,false);
  assert.equal(schedules.views()[0].reason,'late'); assert.equal(schedules.views()[0].systemDelivery,'failed');
  panels.open(); await settle();
  assert.match(await run('document.querySelector("#schedules").textContent'),/시스템 알림 실패/);
  assert.match(await run('document.querySelector("#schedules").textContent'),/서류 확인/);
  assert.match(await run('document.querySelector("#schedules").textContent'),/시간 지남 · 미확인/);
  panels.prompt.setSize(380,610); await settle();
  assert.equal(await run('document.documentElement.scrollWidth <= innerWidth'),true);
  const listImage = path.join(tmpdir(),'jarvis-schedule-list.png');
  await run('document.querySelector("#schedules").scrollIntoView({block:"center"})');
  await settle();
  writeFileSync(listImage,(await panels.prompt.webContents.capturePage()).toPNG());
  await run(`Array.from(document.querySelectorAll('#schedules button')).find(button => button.textContent === '알림 확인').click()`); await settle(); assert.equal(schedules.views().length,0);
  await input('내일 11:00 알람'); await settle(); await run('document.querySelector("#schedule-confirm").click()'); await settle();
  await run(`Array.from(document.querySelectorAll('#timers button')).find(button => button.textContent === '취소').click()`); await settle(); assert.equal(schedules.views().length,0);
  // A schedule read failure must not abort the timer's durable registration or delivery.
  const originalRead = scheduleStore.all.bind(scheduleStore);
  scheduleStore.all = () => { throw new Error('simulated schedule read failure'); };
  assert.equal((await run("window.timerPanel.submit('old-timer','5분 타이머')")).ok,true);
  assert.equal(timer.views().length,1);
  now += 300000; timer.tick(); assert.equal(timer.views()[0].systemDelivery,'failed');
  scheduleStore.all = originalRead;
  // Today card: groups, live update, today's done results, no auto close, routing back to schedules.
  await settle(); fixture.controller.sync();
  assert.equal(timer.submit('today-tea','차 10분 타이머').ok,true);
  const previewsBeforeToday = previewRequests;
  await input('오늘은 뭐 있어?'); await settle();
  assert.equal(await run('document.querySelector("#result").textContent'),'확인할 일 1 · 타이머 1','result line summarises group counts');
  assert.equal(await run('document.querySelector("#today-next").hidden'),true,'no upcoming item today hides the next line');
  assert.equal(previewRequests,previewsBeforeToday); assert.equal(await run('document.querySelector("#schedule-confirmation").hidden'),true);
  assert.equal(await run('document.querySelector("#today-summary").hidden'),false);
  assert.match(await run('document.querySelector("#today-date").textContent'),/9월 26일 \(토\)/);
  assert.match(await run('document.querySelector("#today-groups").textContent'),/확인할 일 1.*타이머 · 시간 지남 · 미확인/);
  assert.doesNotMatch(await run('document.querySelector("#result").textContent'),/초 뒤/,'the today card starts no auto-close countdown');
  assert.equal(await run('document.querySelector("#request").value'),'');
  for (const [id, text] of [['today-meeting','오늘 15:00 회의 리마인더'],['tomorrow-meeting','내일 15:00 보고 리마인더']]) {
    assert.equal(schedules.preview(id,text).ok,true); assert.equal(schedules.confirm(id).ok,true);
  }
  await run('new Promise(resolve => setTimeout(resolve, 1200))');
  assert.match(await run('document.querySelector("#today-groups").textContent'),/오늘 예정 1.*15:00회의/,'card follows changes while open');
  assert.equal(await run('document.querySelector("#result").textContent'),'확인할 일 1 · 오늘 예정 1 · 타이머 1','the summary line follows count changes');
  assert.equal(await run('document.querySelector("#today-next").hidden'),false);
  assert.equal(await run('document.querySelector("#today-next-label").textContent'),'15:00 회의');
  assert.match(await run('document.querySelector("#today-next-left").textContent'),/^\d+시간( \d+분)? 뒤$/);
  // Ticking times change in their own spans; the card's lines are not rebuilt.
  const remainingSpan = '[data-today-remaining="timer:today-tea"]';
  const remainingBefore = await run(`document.querySelector('${remainingSpan}').textContent`);
  const linesBefore = await run('document.querySelectorAll("#today-groups li").length');
  await run(`document.querySelector('${remainingSpan}').closest('li').dataset.marker = 'kept'`);
  // The 1-second tick skips while Chromium reports the window hidden (e.g. covered), so drive the change notice directly.
  now += 2000; panels.refresh(); await settle();
  assert.notEqual(await run(`document.querySelector('${remainingSpan}').textContent`),remainingBefore,'timer remaining updates while open');
  assert.equal(await run('document.querySelectorAll("#today-groups li").length'),linesBefore);
  assert.equal(await run(`document.querySelector('${remainingSpan}').closest('li').dataset.marker`),'kept','the timer line is updated in place, not redrawn');
  assert.doesNotMatch(await run('document.querySelector("#today-groups").textContent'),/보고/,'tomorrow stays out');
  assert.equal(fixture.followups.done({kind:'timer',id:'old-timer'},0),true); panels.refresh(); await settle();
  assert.match(await run('document.querySelector("#today-groups").textContent'),/오늘 한 일 1.*타이머 · 했어요/);
  assert.equal(await run('document.querySelector("#result").textContent'),'오늘 예정 1 · 타이머 1 · 오늘 한 일 1');
  await run('document.querySelector("#result").textContent = "다른 안내"');
  assert.equal(schedules.preview('today-extra','오늘 16:00 산책 리마인더').ok,true); assert.equal(schedules.confirm('today-extra').ok,true); await settle();
  assert.match(await run('document.querySelector("#today-groups").textContent'),/오늘 예정 2/);
  assert.equal(await run('document.querySelector("#result").textContent'),'다른 안내','a newer message is never replaced by the summary line');
  assert.equal(schedules.cancel('today-extra').ok,true); await settle();
  assert.doesNotMatch(await run('document.querySelector("#today-groups").textContent'),/확인할 일/);
  assert.equal(schedules.cancel('today-meeting').ok,true); await settle();
  assert.doesNotMatch(await run('document.querySelector("#today-groups").textContent'),/회의/,'cancelled items leave the card');
  assert.equal(await run('document.querySelector("#today-next").hidden'),true,'the next line hides when nothing is upcoming');
  // Typing keeps the card for reading; the result line clears as for any new input.
  await run(`(() => { const el=document.querySelector('#request'); el.value='회의 취'; el.dispatchEvent(new Event('input')); })()`); await settle();
  assert.equal(await run('document.querySelector("#today-summary").hidden'),false,'typing keeps the card for reading');
  assert.equal(await run('document.querySelector("#result").textContent'),'');
  await run(`(() => { const el=document.querySelector('#request'); el.value=''; el.dispatchEvent(new Event('input')); })()`);
  panels.prompt.setSize(380,610); await settle();
  assert.equal(await run('document.documentElement.scrollWidth <= innerWidth'),true);
  await run('document.querySelector("#today-summary").scrollIntoView({block:"center"})'); await settle();
  const todayImage = path.join(tmpdir(),'jarvis-today-card.png');
  writeFileSync(todayImage,(await panels.prompt.webContents.capturePage()).toPNG());
  assert.equal(panels.prompt.isVisible(),true,'the window stays open for reading');
  await input('오늘 18:30 퇴근 알람'); await settle();
  assert.equal(previewRequests,previewsBeforeToday+1,'a today schedule request still previews');
  assert.equal(await run('document.querySelector("#today-summary").hidden'),true);
  await run('document.querySelector("#schedule-edit").click()'); await settle();
  assert.equal(timer.cancel('today-tea').ok,true);
  await input('오늘 할 일'); await settle(); assert.equal(await run('document.querySelector("#today-summary").hidden'),false);
  assert.equal(await run('document.querySelector("#result").textContent'),'오늘 남은 일정은 없고, 1개를 끝냈어요.');
  await run('document.querySelector("#today-close").click()'); await settle();
  assert.equal(await run('document.querySelector("#today-summary").hidden'),true);
  await input('오늘 할일'); await settle(); await run('window.timerPanel.close()'); await settle(); panels.open(); await settle();
  assert.equal(await run('document.querySelector("#today-summary").hidden'),true,'closing the window clears the card');
  // Schedule questions the baby cannot read yet get a usage hint, not a timer or time prompt; registrations keep their route.
  const previewsBeforeHint = previewRequests, timersBeforeHint = timer.views().length;
  for (const question of ['일정 알려줘','다음 달 일정 알려줘','오늘 일정 어떻게 돼?']) {
    await input(question); await settle();
    assert.equal(await run('document.querySelector("#result").textContent'),TODAY_QUESTION_HINT,question);
    assert.equal(await run('document.querySelector("#result").dataset.tone'),'info');
    assert.equal(await run('document.querySelector("#request").value'),question,'the question stays for editing');
    assert.equal(await run('document.querySelector("#today-summary").hidden'),true);
  }
  assert.equal(previewRequests,previewsBeforeHint); assert.equal(timer.views().length,timersBeforeHint);
  // 2026-10-26 A3: a tomorrow question is read like a today question — its result line names 내일, and it is no schedule preview.
  await input('내일 일정 알려줘'); await settle();
  assert.match(await run('document.querySelector("#result").textContent'),/^내일 /,'the tomorrow answer names the asked day');
  assert.equal(await run('document.querySelector("#result").dataset.tone'),'done');
  assert.equal(previewRequests,previewsBeforeHint,'a tomorrow question never becomes a schedule preview');
  await run('document.querySelector("#today-close").click()'); await settle();
  // 2026-10-26 A2: a spoken cancel lists the matching item as a button and changes nothing until it is pressed.
  await run('window.schedulePanel.preview("edit-target", "내일 오전 7시 회의 준비 알람").then(r => window.schedulePanel.confirm("edit-target"))'); await settle();
  const liveBefore = schedules.views().length, previewsBeforeEdit = previewRequests; // the registration above used the preview channel itself
  await input('회의 알람 취소해'); await settle();
  assert.equal(await run('document.querySelectorAll("#schedule-choices button[data-edit-key]").length'), 1, 'one matching alarm, one button');
  assert.match(await run('document.querySelector("#result").textContent'), /취소할까요/);
  assert.equal(schedules.views().length, liveBefore, 'nothing is cancelled before the button');
  assert.equal(previewRequests, previewsBeforeEdit, 'a spoken cancel never becomes a new schedule preview');
  await run('document.querySelector("#schedule-choices button[data-edit-key]").click()'); await settle();
  assert.equal(schedules.views().length, liveBefore - 1, 'the chosen alarm is cancelled');
  assert.match(await run('document.querySelector("#result").textContent'), /취소했어요/);
  await input('회의 알람 취소해'); await settle();
  assert.match(await run('document.querySelector("#result").textContent'), /찾지 못했어요/, 'a cancelled item is no longer a candidate');
  await input('오늘 할 일 리마인더해줘'); await settle();
  assert.equal(previewRequests,previewsBeforeEdit+1,'a registration sentence still reaches the schedule preview');
  await input('뭐 있어?'); await settle();
  assert.match(await run('document.querySelector("#result").textContent'),/타이머/,'unclear talk keeps the existing reply');
  // If the today channel is unavailable, requests fall back to their normal route instead of stopping.
  ipcMain.removeHandler('today:ask');
  const previewsWithoutToday = previewRequests;
  await input('오늘 23:00 서류 알람'); await settle();
  assert.equal(previewRequests,previewsWithoutToday+1,'schedule preview still runs without the today channel');
  assert.equal(await run('document.querySelector("#schedule-confirmation").hidden'),false);
  assert.match(await run('document.querySelector("#schedule-summary").textContent'),/23:00[\s\S]*서류/);
  await run('document.querySelector("#schedule-edit").click()'); await settle();
  register('today:ask',todayAsk);
  schedules.cancel('tomorrow-meeting');
  // Weekday repeat: the summary shows the rule and next occurrence; the list marks it ↻ with skip/stop instead of cancel.
  now = new Date(2026,8,26,9).getTime();
  await input('매일 오전 9시 약 알람'); await settle();
  assert.match(await run('document.querySelector("#schedule-summary").textContent'),/↻ 매일 09:00/);
  assert.match(await run('document.querySelector("#schedule-summary").textContent'),/다음 회차 2026-09-27 09:00/);
  assert.equal(schedules.views().length,0,'repeat preview stores nothing');
  await run('document.querySelector("#schedule-confirm").click()'); await settle();
  assert.equal(schedules.recurrences().length,1); assert.equal(schedules.views().length,1);
  assert.match(await run('document.querySelector("#result").textContent'),/매일 09:00/);
  assert.equal(await run('document.querySelector("#result").dataset.tone'),'done','repeat results use the result card (D-077)');
  assert.match(await run('document.querySelector("#timers").textContent'),/↻ 매일/);
  const labels = await run(`Array.from(document.querySelectorAll('#timers article button')).map(b => b.textContent)`);
  assert.deepEqual(labels.filter((l: string) => l !== '취소'),['이번만 건너뛰기','반복 그만']);
  assert.equal(labels.includes('취소'),false,'a pending repeat occurrence has no plain cancel');
  await run(`Array.from(document.querySelectorAll('#timers button')).find(button => button.textContent === '이번만 건너뛰기').click()`); await settle();
  assert.match(await run('document.querySelector("#result").textContent'),/이번 회차만/);
  assert.equal(await run('document.querySelector("#result").dataset.tone'),'done');
  assert.deepEqual(schedules.views().map(r => r.localDateTime),['2026-09-28 09:00'],'skip lines up the next occurrence');
  await run(`Array.from(document.querySelectorAll('#timers button')).find(button => button.textContent === '반복 그만').click()`); await settle();
  assert.match(await run('document.querySelector("#result").textContent'),/멈췄습니다/);
  assert.equal(await run('document.querySelector("#result").dataset.tone'),'done');
  assert.equal(schedules.views().length,0); assert.equal(schedules.recurrences()[0].status,'stopped');
  assert.match(await run('document.querySelector("#timers").textContent'),/진행 중인 일정이 없어요/);
  const connect = async () => {
    const choices = await calendar.connect('icloud');
    assert.ok('token' in choices);
    assert.equal(await calendar.select(choices.token, 0, true), true);
  };
  const option = () => run(`[
    document.querySelector('#schedule-calendar-option').hidden,
    document.querySelector('#schedule-add-calendar').checked,
  ]`);
  const checkCalendar = () => run('document.querySelector("#schedule-add-calendar").click()');
  const confirm = () => run('document.querySelector("#schedule-confirm").click()');
  const capture = async (name: string, selector = '#schedule-confirmation') => {
    const output = process.env.JARVIS_SCHEDULE_CALENDAR_SCREENS;
    if (!output) return;
    await run(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:"center"})`);
    await settle();
    writeFileSync(path.join(output, name + '.png'), (await panels.prompt.webContents.capturePage()).toPNG());
  };
  panels.prompt.setSize(460, 610);
  await input('내일 오전 10시 분리수거 알려 줘'); await settle();
  assert.deepEqual(await option(), [true, false]);
  await capture('01-disconnected');
  await run('window.timerPanel.close()'); await settle();
  offerCalendarIntroduction = true;
  panels.open(); await settle();
  assert.equal(await run('document.querySelector("#settings-introduction").hidden'), false);
  assert.match(await run('document.querySelector("#settings-introduction-title").textContent'), /일정마다 선택해서/);
  await capture('11-connection-introduction', '#settings-introduction');
  await run('document.querySelector("#settings-introduction-decline").click()');
  offerCalendarIntroduction = false;
  await connect();
  await input('오늘은 오후 5시에 도서 반납 알려 줘'); await settle();
  assert.deepEqual(await option(), [false, false]);
  assert.equal(await run('document.querySelector("#schedule-calendar-name").textContent'), target.name);
  await capture('02-unchecked');
  await confirm(); await settle();
  assert.equal(schedules.views().length, 1);
  assert.equal(calendarWrites.length, 0);
  assert.deepEqual(calendar.state().pending, []);
  assert.equal(calendar.selection()?.name, target.name);

  child = true;
  await input('내일 우산 챙기기 알려 줘'); await settle();
  assert.equal(await run('document.querySelector("#schedule-time").value'), '09:00');
  assert.deepEqual(await option(), [false, false]);
  await run('document.querySelector("#schedule-time").value = "15:35"');
  await checkCalendar();
  assert.deepEqual(await option(), [false, true]);
  await capture('03-checked-edited-time');
  const insert = scheduleStore.insert.bind(scheduleStore);
  scheduleStore.insert = () => { throw new Error('simulated write failure'); };
  await confirm(); await settle();
  assert.equal(calendarWrites.length, 0);
  assert.deepEqual(calendar.state().pending, []);
  assert.deepEqual(await option(), [false, true]);
  scheduleStore.insert = insert;
  await run('document.querySelector("#schedule-confirm").click(); document.querySelector("#schedule-confirm").click()');
  await settle();
  const saved = schedules.views().find(row => row.content.includes('우산'));
  assert.ok(saved);
  assert.equal(saved.localDateTime.slice(11), '15:35');
  assert.deepEqual(calendarWrites, [{ kind: 'timed', title: saved.content, at: saved.dueAt, timeZone: saved.timeZone }]);

  panels.prompt.setSize(380, 460);
  await input('내일 오후 3시에 약 타기 알려 줘'); await settle();
  assert.deepEqual(await option(), [false, false], 'a new request clears the prior selection');
  await checkCalendar();
  await connect(); // Reselecting the same destination changes its approval version.
  await confirm(); await settle();
  assert.equal(schedules.views().length, 2);
  assert.equal(calendarWrites.length, 1);
  assert.match(await run('document.querySelector("#result").textContent'), /캘린더가 바뀌었어요/);
  await capture('04-target-changed', '#result');
  await input('내일 오후 3시에 약 타기 알려 줘'); await settle();
  assert.deepEqual(await option(), [false, false]);
  await run('document.querySelector("#schedule-add-calendar").focus()');
  await capture('05-narrow-keyboard-focus');
  assert.equal(await run('document.documentElement.scrollWidth <= window.innerWidth'), true);
  await checkCalendar(); await input('캘린더는 필요 없어'); await settle();
  assert.deepEqual(await option(), [true, false]);
  assert.equal(await run('document.querySelector("#schedule-calendar").hidden'), false);
  await capture('06-explicit-exclusion');
  await confirm(); await settle();
  assert.equal(calendarWrites.length, 1);

  await input('매주 금요일 오후 4시 책 정리 알려 줘'); await settle();
  assert.deepEqual(await option(), [true, false]);
  await capture('07-recurrence');

  await input('낼 오후 3시에 책 반납하라고 해'); await settle();
  assert.deepEqual(await option(), [false, false]);
  assert.match(await run('document.querySelector("#ai-understood").textContent'), /알아들은 말.*책 반납/);
  await capture('10-ai-interpretation');

  await input('모레 오후 4시 물 주기 알려 줘'); await settle();
  calendarResult = 'retry';
  await checkCalendar(); await confirm(); await settle();
  assert.equal(calendarWrites.length, 2);
  assert.equal(schedules.views().length, 4);
  assert.match(await run('document.querySelector("#result").textContent'), /캘린더/);
  await capture('08-calendar-write-failure', '#result');
  assert.ok(panels.openSettings('calendar'));
  await settle();
  assert.equal(calendar.state().pending.length, 1);
  await capture('09-settings-pending', '#calendar-settings');
  calendarResult = 'saved';
  await run('document.querySelector("#calendar-pending li button").click()'); await settle();
  assert.equal(calendarWrites.length, 3);
  assert.deepEqual(calendarWrites[2], calendarWrites[1]);
  assert.deepEqual(calendar.state().pending, []);
  assert.equal(schedules.views().length, 4);

  panels.open();
  await settle();
  await input('매주 주말에만 오전 10시 장보기 알람해줘'); await settle();
  assert.match(await run('document.querySelector("#schedule-summary").textContent'), /↻ 주말 10:00/);
  assert.equal(schedules.views().length, 4);
  await input('매주 주중에만 오전 7시 운동 알람'); await settle();
  assert.match(await run('document.querySelector("#schedule-summary").textContent'), /↻ 평일 07:00/);
  assert.equal(schedules.views().length, 4);
  await input('내일 6시 반에 미팅 잡혔어. 20분에 알람해줘'); await settle();
  assert.deepEqual(await run('Array.from(document.querySelectorAll("#schedule-choices button"), button => button.textContent)'), ['오전 6:20', '오후 6:20']);
  await run('document.querySelectorAll("#schedule-choices button")[1].click()'); await settle();
  assert.match(await run('document.querySelector("#schedule-summary").textContent'), /2026-09-27 18:20[\s\S]*미팅/);
  assert.equal(schedules.views().length, 4);
  await confirm(); await settle();
  assert.equal(schedules.views().length, 5);

  now = new Date(2026, 8, 28, 6, 25).getTime();
  const savedCount = schedules.records().length;
  await input('오후 6시에 미팅 잡혔어. 오후 5시 알람 하지 마'); await settle();
  assert.match(await run('document.querySelector("#result").textContent'), /알림을 등록하지 않았어요/);
  assert.equal(await run('document.querySelector("#schedule-confirmation").hidden'), true);
  assert.equal(schedules.records().length, savedCount);

  await input('6시 반에 미팅 잡혔어. 20분에 알람해줘'); await settle();
  assert.match(await run('document.querySelector("#result").textContent'), /오전 6:20.*이미 지났.*오후/);
  assert.equal(await run('document.querySelector("#schedule-confirmation").hidden'), true);
  assert.deepEqual(await run('Array.from(document.querySelectorAll("#schedule-choices button"), button => button.textContent)'), ['오후 6:20']);
  assert.equal(schedules.records().length, savedCount);
  await run('document.querySelector("#schedule-choices button").click()'); await settle();
  assert.match(await run('document.querySelector("#schedule-summary").textContent'), /2026-09-28 18:20[\s\S]*미팅/);
  assert.equal(schedules.records().length, savedCount);
  await confirm(); await settle();
  assert.equal(schedules.records().length, savedCount + 1);

  await settle(); // Drain queued UI reads before removing IPC handlers.
  console.log('PASS: schedule preview/confirmation, weekday repeat (summary, ↻ list, skip, stop), Korean composition guard, sender/argument validation, edit/close, cancellation, no automatic notice, failure inbox, narrow layout, timer coexistence and today card');
  console.log('SCREENSHOTS:'+previewImage+','+listImage+','+todayImage);
  console.log('PASS: calendar opt-in, per-request reset, edited time, exclusion, duplicate confirmation, changed target, and retry');
  typing.destroy(); panels.dispose(); fixture.dispose(); calendar.dispose(); timer.dispose(); schedules.dispose(); clearTimeout(timeout); rmSync(directory,{recursive:true,force:true}); app.quit();
}).catch(error => { console.error(error); clearTimeout(timeout); app.exit(1); });
