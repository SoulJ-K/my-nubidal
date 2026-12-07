import {TaskRepository} from '../src/storage/task-repository';
import assert from 'node:assert/strict';
import {app} from 'electron';
import {mkdtempSync,rmSync,mkdirSync,writeFileSync,existsSync} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {TimerRepository} from '../src/storage/timer-repository';
import {ScheduleRepository} from '../src/storage/schedule-repository';
import {TimerService} from '../src/assistant/timer';
import {ReminderService} from '../src/assistant/reminders';
import {TaskService} from '../src/assistant/tasks';
import {PreparationService} from '../src/assistant/preparation';
import {createAssistantFixture} from './assistant-fixture';
import {createPromptWindows} from '../src/main/prompt-window';
const directory=mkdtempSync(path.join(tmpdir(),'jarvis-tasks-screen-'));
app.setPath('userData',directory);app.on('window-all-closed',()=>{});
app.on('quit',()=>rmSync(directory,{recursive:true,force:true,maxRetries:3,retryDelay:100}));
const timeout=setTimeout(()=>app.exit(2),60000);
app.whenReady().then(async()=>{
 app.dock?.hide(); let now=new Date(2026,10,18,17).getTime();
 let child = true;
 let panels:Awaited<ReturnType<typeof createPromptWindows>>;
 const timers=new TimerService(new TimerRepository(directory),{wall:()=>now,monotonic:()=>now},report=>report('failed'),()=>panels?.refresh());
 const schedules=new ReminderService(new ScheduleRepository(directory),()=>now,(_row,report)=>report('failed'),()=>panels?.refresh(),{child:()=>child});
 let tasks=new TaskService(directory,()=>now);
 let adult = false;
 let preparation = new PreparationService(tasks, () => schedules.views(), () => adult, () => now);
 const fixture=createAssistantFixture(directory,timers,schedules,()=>now,()=>panels?.refresh());fixture.controller.useTasks(tasks);
 panels=await createPromptWindows(timers,false,schedules,undefined,{...fixture.assistant,
   canLinkPreparation:()=>adult,
   preparation:{links:id=>preparation.links(id),setLink:(id,expected,schedule)=>preparation.setLink(id,expected,schedule)},
   tasks:{ask:t=>tasks.ask(t),prepare:(id,a,d)=>tasks.prepare(id,a,d),confirm:t=>tasks.confirm(t),complete:id=>tasks.complete(id),discard:()=>tasks.discard()}});
 await fixture.loadCard();
 panels.prompt.webContents.setBackgroundThrottling(false);
 panels.prompt.show=()=>{};panels.prompt.focus=()=>{};panels.prompt.isVisible=()=>true;panels.prompt.isFocused=()=>false;
 const run=(s:string)=>panels.prompt.webContents.executeJavaScript(s);
 const settle=()=>run('new Promise(resolve=>{const tick=()=>document.querySelector("#timer-form").getAttribute("aria-busy")==="true"?setTimeout(tick,20):setTimeout(resolve,100);setTimeout(tick,30);})');
 const say=async(text:string)=>{await run(`(()=>{let e=document.querySelector('#request');e.value=${JSON.stringify(text)};e.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('#timer-form').requestSubmit();})()`);await settle();return run('document.querySelector("#result").textContent');};
 const click=async(selector:string)=>{await run(`document.querySelector(${JSON.stringify(selector)}).click()`);await settle();};
 const out=path.resolve(process.env.JARVIS_TASK_SCREENS ?? 'out/task-screens');mkdirSync(out,{recursive:true});
 const shot=async(name:string,selector='#task-confirmation')=>{await run(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'start'})`);await settle();writeFileSync(path.join(out,name+'.png'),(await panels.prompt.webContents.capturePage()).toPNG());};
 panels.open();await settle();
 assert.match(await say('오늘 세탁 추가해 줘'),/아직 저장/);assert.equal(existsSync(path.join(directory,'assistant/tasks.sqlite3')),false);await shot('01-add');
 await click('#task-save');assert.equal(tasks.records().length,1);await shot('02-saved','#result');
 await say('오늘 세탁 추가해줘');await click('#task-save');
 await say('오늘 뭐 해야 돼?');assert.equal(await run('document.querySelectorAll(".task-actions").length'),2);await shot('03-today','#today-summary');
 now=new Date(2026,10,20,10).getTime();
 tasks.dispose();tasks=new TaskService(directory,()=>now);fixture.controller.useTasks(tasks);
 await say('오늘은 할 일 보여줘');assert.match(await run('document.querySelector("#today-groups").textContent'),/이전 날짜의 남은 할 일/);await shot('04-overdue','#today-summary');
 await click('.task-actions button:nth-child(2)');await run('document.querySelector(".task-actions input").value="2026-11-21"');await shot('05-move-date','#today-summary');
 await click('.task-actions button');assert.equal(tasks.records().every(r=>r.date==='2026-11-18'),true);await shot('06-move-confirm');await click('#task-save');
 assert.equal(tasks.records().filter(r=>r.date==='2026-11-21').length,1);
 await say('오늘 할 일');await click('.task-actions button:first-child');assert.equal(tasks.records().filter(r=>r.status==='done').length,1);await shot('07-done','#today-summary');
 await say('내일 할 일');await click('.task-actions button:nth-child(3)');await shot('08-cancel-confirm');await click('#task-edit');assert.equal(tasks.records().filter(r=>r.status==='pending').length,1);
 await say('내일 할 일');await click('.task-actions button:nth-child(3)');await click('#task-save');await say('내일 할 일');await shot('09-empty','#result');
 assert.equal(tasks.records().filter(r=>r.status==='cancelled').length,1);
 assert.match(await say('오늘 오후 3시 세탁 추가해줘'),/섞여/);assert.equal(schedules.records().length,0);await shot('10-mixed','#result');
 assert.match(await say('내일 세탁 알려줘'),/오전 9시/);await shot('11-old-reminder','#schedule-confirmation');await click('#schedule-edit');
 await say('오늘 '+ '긴 할 일 '.repeat(15)+'추가해줘');await click('#task-save');await say('오늘 할 일');panels.prompt.setSize(380,610);await settle();
 assert.equal(await run('document.documentElement.scrollWidth<=innerWidth'),true);await shot('12-narrow','#today-summary');
 panels.prompt.setSize(460,610);
 const originalInsert=TaskRepository.prototype.insert;
 try {
  TaskRepository.prototype.insert=()=>{throw new Error('TEST_WRITE_FAILED');};
  await say('오늘 오류 시험 추가해줘');await click('#task-save');assert.match(await run('document.querySelector("#result").textContent'),/저장하지 못/);await shot('13-write-failure','#result');
 } finally {TaskRepository.prototype.insert=originalInsert;}
 await click('#task-edit');
 const originalRecords=tasks.records.bind(tasks);
 try {
  tasks.records=()=>{throw new Error('TEST_READ_FAILED');};
  await say('오늘 할 일');assert.match(await run('document.querySelector("#today-groups").textContent'),/읽지 못/);await shot('14-read-failure','#today-summary');
 } finally {tasks.records=originalRecords;}
 const countBefore = tasks.records().length;
 child = false;
 assert.match(await say('나 오늘 병원 가야 해'), /아직 저장/);
 assert.match(await run('document.querySelector("#task-text").textContent'), /병원 가기/);
 assert.equal(tasks.records().length, countBefore);
 await shot('15-natural-confirm');
 await click('#task-edit');
 assert.equal(tasks.records().length, countBefore);
 assert.match(await say('나 오늘 이력서 수정해야 해'), /아직 저장/);
 await click('#task-save');
 assert.equal(tasks.records().find(row => row.text === '이력서 수정')?.date, '2026-11-20');
 child = true;
 for (const sentence of ['오늘 병원 다녀왔어', '오늘 병원 갈까 말까 고민 중이야']) {
  await say(sentence);
  assert.equal(await run('document.querySelector("#task-confirmation").hidden && document.querySelector("#schedule-confirmation").hidden'), true, sentence);
 }
 assert.equal(tasks.records().length, countBefore + 1);
 adult = true;
 preparation = new PreparationService(tasks, () => schedules.views(), () => adult, () => now);
 await say('내일 검토 자료 추가해줘'); await click('#task-save');
 await say('내일 할 일');
 const press = async (label:string) => {
   const result = await run(`(() => {
     const buttons = Array.from(document.querySelectorAll('.task-actions button'));
     const found = buttons.find(b => b.textContent === ${JSON.stringify(label)});
     if (!found) return buttons.map(b => b.textContent);
     found.click(); return true;
   })()`);
   assert.equal(result, true, `button ${label}: ${JSON.stringify(result)}`);
   await settle();
 };
 await press('준비 일정 연결');
 assert.match(await run("document.querySelector('.task-actions select').textContent"), /연결할 예정 일정이 없어요/);
 await shot('16-preparation-empty','#today-summary');
 await press('닫기');
 const scheduled = schedules.preview('link-test', '내일 오후 5시 실험 일정 리마인더');
 assert.ok(scheduled.ok);
 assert.ok(schedules.confirm('link-test').ok);
 await say('내일 할 일');
 await press('준비 일정 연결');
 assert.equal(await run("document.activeElement.tagName"), 'SELECT');
 await run(`(() => { const select = document.querySelector('.task-actions select'); select.value = 'link-test'; select.dispatchEvent(new Event('change')); })()`);
 await shot('17-preparation-link','#today-summary');
 assert.equal(tasks.records().find(row => row.text === '검토 자료')?.preparationScheduleId, undefined);
 await press('연결 저장');
 assert.equal(tasks.records().find(row => row.text === '검토 자료')?.preparationScheduleId, 'link-test');
 await press('준비 일정 연결');
 await shot('18-preparation-linked','#today-summary');
 await press('연결 해제');
 assert.equal(tasks.records().find(row => row.text === '검토 자료')?.preparationScheduleId, undefined);
 clearTimeout(timeout);console.log('PASS task input, confirmation, identity, overdue, move, complete, cancel, restart, empty, mixed input, child 9am, narrow layout');
 tasks.dispose();panels.dispose();fixture.dispose();timers.dispose();schedules.dispose();app.exit(0);
}).catch(e=>{console.error(e);app.exit(1);});
