import { PreparationService } from '../src/assistant/preparation';
import type { ScheduleRecord } from '../src/shared/schedule';
import { isCalendarRequest, routeRequest } from '../src/assistant/request-route';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync, existsSync, readFileSync, statSync, mkdirSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { TaskService } from '../src/assistant/tasks';
import { FollowupService } from '../src/assistant/followup';
import { FollowupRepository } from '../src/storage/followup-repository';
import { parseTaskRequest } from '../src/assistant/task-request';
import { TaskRepository, taskDatabasePath } from '../src/storage/task-repository';
import { buildTodaySummary, parseDayQuestion } from '../src/assistant/today-summary';
import { parseSchedule } from '../src/assistant/time-parser';
import { validTaskDate, type TaskReply } from '../src/shared/task';
const base=new Date(2026,10,18,17).getTime();
const token=(reply:TaskReply|null)=>{assert.equal(reply?.kind,'confirm');if(reply?.kind!=='confirm')throw Error();return reply.token;};
function setup(t:test.TestContext){
 const dir=mkdtempSync(path.join(tmpdir(),'jarvis-task-'));let now=base;
 let service=new TaskService(dir,()=>now);
 t.after(()=>{service.dispose();rmSync(dir,{recursive:true,force:true});});
 return {dir,get service(){return service;},at:(n:number)=>now=n,restart(){service.dispose();service=new TaskService(dir,()=>now);},
 add(text='오늘 세탁 추가해 줘'){assert.equal(service.confirm(token(service.ask(text))).ok,true);}};
}
test('explicit date-only add; ambiguous times, repeated dates and unsupported days never lose information',()=>{
 for(const text of ['오늘 세탁 추가해 줘','오늘은 세탁 추가해줘','오늘 할 일에 세탁 추가해 주세요.'])
  assert.deepEqual(parseTaskRequest(text,base),{text:'세탁',date:'2026-11-18'});
 for(const text of ['내일 서류 제출 추가해줘','모레 서류 제출 추가해줘','2027-01-01 새해 계획 추가해줘','12월 1일 서류 추가해줘','19일 세탁 추가해줘'])assert.ok('date' in parseTaskRequest(text,base)!);
 for(const text of ['오늘 3시 세탁 추가해 줘','오늘 오후 세탁 추가해 줘','오늘 내일 세탁 추가해 줘','오늘 20일 세탁 추가해 줘','오늘 매일 세탁 추가해 줘','다음 달 20일 세탁 추가해 줘','오늘 10분 뒤 세탁 추가해 줘','오늘 세탁 알려줘 추가해 줘','오늘 오후 세시 세탁 추가해 줘','오늘 세시 세탁 추가해 줘','2026-02-30 세탁 추가해 줘','2026-11-17 세탁 추가해 줘','세탁 추가해줘','오늘 세탁 타이머 추가해줘'])assert.ok('error' in parseTaskRequest(text,base)!,text);
 assert.equal(parseTaskRequest('내일 세탁 알려줘',base),null);
 const existing=parseSchedule('old','내일 세탁 알려줘',base,{child:true});assert.equal(existing.ok,true);if(existing.ok)assert.ok(existing.filledTime);
 assert.equal(validTaskDate('2027-02-29'),false);assert.equal(validTaskDate('2028-02-29'),true);
});
test('confirmation, same-name identity, cancel and move confirmation, restart, completed history and overdue original date',t=>{
 const f=setup(t);assert.deepEqual(f.service.records(),[]);assert.equal(existsSync(taskDatabasePath(f.dir)),false);
 const draft=token(f.service.ask('오늘 세탁 추가해줘'));f.service.discard();assert.equal(f.service.confirm(draft).ok,false);
 f.add();f.add();const [a,b]=f.service.records();assert.notEqual(a.id,b.id);
 f.at(new Date(2026,10,20,10).getTime());f.restart();
 let summary=buildTodaySummary([],[],new Date(2026,10,20,10).getTime(),undefined,f.service.records());
 assert.equal(summary.overdueTasks?.length,2);assert.equal(summary.overdueTasks![0].time,'2026-11-18');assert.equal(summary.empty,false);assert.equal(summary.next,null);
 const move=token(f.service.prepare(a.id,'move','2026-11-21'));assert.equal(f.service.records().find(r=>r.id===a.id)!.date,'2026-11-18');assert.equal(f.service.confirm(move).ok,true);
 assert.equal(f.service.complete(b.id).ok,true);assert.equal(f.service.complete(b.id).ok,false);
 const cancel=token(f.service.prepare(a.id,'cancel'));assert.equal(f.service.records().find(r=>r.id===a.id)!.status,'pending');assert.equal(f.service.confirm(cancel).ok,true);
 f.restart();summary=buildTodaySummary([],[],new Date(2026,10,20,10).getTime(),undefined,f.service.records());assert.equal(summary.overdueTasks?.length,0);assert.equal(summary.done.length,1);
 assert.equal(statSync(taskDatabasePath(f.dir)).mode&0o777,0o600);
});
test('midnight invalidates add preview; no automatic date migration; invalid or stale changes preserve data',t=>{
 const f=setup(t);const draft=token(f.service.ask('오늘 세탁 추가해줘'));f.at(new Date(2026,10,19).getTime());assert.equal(f.service.confirm(draft).ok,false);assert.equal(existsSync(taskDatabasePath(f.dir)),false);
 f.add();const row=f.service.records()[0];assert.equal(f.service.prepare(row.id,'move','2026-02-30').kind,'message');assert.equal(f.service.prepare(row.id,'move','2026-11-18').kind,'message');
 const pending=token(f.service.prepare(row.id,'cancel'));f.service.complete(row.id);assert.equal(f.service.confirm(pending).ok,false);
 const bytes=readFileSync(taskDatabasePath(f.dir));f.restart();assert.deepEqual(readFileSync(taskDatabasePath(f.dir)),bytes);
});
test('day and week queries include only selected tasks; old pending items belong only to today',t=>{
 const f=setup(t);f.add();f.add('내일 세탁 추가해줘');f.add('모레 청소 추가해줘');
 const tomorrow=parseDayQuestion('내일 뭐 해야 돼?',base)!;
 const summary=buildTodaySummary([],[],base,tomorrow,f.service.records());assert.equal(summary.tasks?.length,1);assert.equal(summary.tasks![0].time,'2026-11-19');assert.equal(summary.overdueTasks?.length,0);
});

test('open today refreshes reuse rows; only writes invalidate the task cache',t=>{
 const f=setup(t);f.add();const original=TaskRepository.prototype.all;let reads=0;
 TaskRepository.prototype.all=function(){reads++;return original.call(this);};
 try {f.service.records();const first=reads;for(let i=0;i<120;i++)f.service.records();assert.equal(reads,first);
  const row=f.service.records()[0];f.service.complete(row.id);const after=reads;f.service.records();assert.equal(reads,after+1);
 } finally {TaskRepository.prototype.all=original;}
});
test('year boundary and leap dates resolve without adding an artificial time',()=>{
 const now=new Date(2026,11,31,23,59).getTime();assert.deepEqual(parseTaskRequest('내일 청소 추가해줘',now),{text:'청소',date:'2027-01-01'});
 assert.deepEqual(parseTaskRequest('1일 청소 추가해줘',now),{text:'청소',date:'2027-01-01'});
 assert.ok('error' in parseTaskRequest('2027-02-29 청소 추가해줘',now)!);
 assert.deepEqual(parseTaskRequest('2028-02-29 청소 추가해줘',now),{text:'청소',date:'2028-02-29'});
});


test('damaged, foreign, empty and linked stores are refused byte-for-byte; write failure preserves pending state',t=>{
 for(const damage of ['empty','foreign','future','row','link']) {
  const f=setup(t);mkdirSync(path.join(f.dir,'assistant'));
  const file=taskDatabasePath(f.dir);
  if(damage==='empty')writeFileSync(file,'');
  else if(damage==='link'){const target=path.join(f.dir,'target');writeFileSync(target,'');symlinkSync(target,file);}
  else {TaskRepository.open(f.dir,{create:true})!.close();const db=new DatabaseSync(file);try{db.exec(damage==='foreign'?'PRAGMA application_id=0':damage==='future'?'PRAGMA user_version=2':`INSERT INTO tasks VALUES ('bad','{}')`);}finally{db.close();}}
  const before=readFileSync(file);assert.throws(()=>TaskRepository.open(f.dir),/TASK_STORAGE_INVALID/);assert.deepEqual(readFileSync(file),before);
 }
 const f=setup(t);f.add();const row=f.service.records()[0];
 const db=new DatabaseSync(taskDatabasePath(f.dir));db.exec("CREATE TRIGGER refuse BEFORE UPDATE ON tasks BEGIN SELECT RAISE(ABORT,'FAIL'); END");db.close();
 assert.equal(f.service.complete(row.id).ok,false);assert.equal(f.service.records()[0].status,'pending');
 assert.equal(f.service.confirm(token(f.service.prepare(row.id,'cancel'))).ok,false);assert.equal(f.service.records()[0].status,'pending');
});
test('egg cannot create or apply tasks; confirmed draft is one use and app restart discards it',t=>{
 const f=setup(t);let enabled=false;const s=new TaskService(f.dir,()=>base,()=>enabled);t.after(()=>s.dispose());
 assert.equal(s.ask('오늘 청소 추가해줘'),null);enabled=true;const draft=token(s.ask('오늘 청소 추가해줘'));enabled=false;assert.equal(s.confirm(draft).ok,false);enabled=true;
 assert.equal(s.confirm(draft).ok,true);assert.equal(s.confirm(draft).ok,false);s.dispose();assert.equal(s.confirm(draft).ok,false);
});


test('a fresh process reads persisted task state without making schedules or changing original dates',t=>{
 const f=setup(t);f.add();const row=f.service.records()[0];f.service.complete(row.id);f.service.dispose();
 const child=spawnSync(process.execPath,['-e',`
 const {TaskService}=require(${JSON.stringify(path.resolve(__dirname,'../src/assistant/tasks.js'))});
 const s=new TaskService(${JSON.stringify(f.dir)},()=>${base+86400000});
 const r=s.records();if(r.length!==1||r[0].status!=='done'||r[0].date!=='2026-11-18')process.exit(1);s.dispose();
 `],{env:{...process.env,ELECTRON_RUN_AS_NODE:'1'},encoding:'utf8',timeout:10000});
 assert.equal(child.status,0,child.stderr);assert.equal(existsSync(path.join(f.dir,'assistant/schedules.sqlite3')),false);
});

test('clear today obligations become task candidates and conversation is not turned into a reminder', () => {
  for (const [input, text] of [
    ['나 오늘 병원 가야 해', '병원 가기'],
    ['나 오늘 이력서 수정해야 해', '이력서 수정'],
    ['저는 오늘 서류 보내야 합니다.', '서류 보내기'],
    ['오늘은 저 운동해야 돼요', '운동'],
    ['오늘 일정 확인해야 해', '일정 확인'],
  ]) assert.deepEqual(parseTaskRequest(input, base), { text, date: '2026-11-18' }, input);

  for (const input of [
    '오늘 병원 다녀왔어', '나 오늘 오후에 병원 다녀왔어', '오늘 병원 갈까 말까 고민 중이야',
    '나 오늘 책 읽었어', '오늘 글 썼어', '오늘 이력서 고쳤어요', '오늘 가방 챙겼어', '오늘 약국 들렀습니다',
    '오늘 이력서 수정해야겠네', '오늘 병원 가야 할지 모르겠어', '오늘 날씨 좋다',
  ]) {
    assert.equal(parseTaskRequest(input, base), null, input);
    assert.equal(isCalendarRequest(input), false, input);
    assert.equal(routeRequest(input), 'timer', input);
  }
  for (const input of [
    '오늘 병원 가야 해?', '오늘 뭐 해야 돼?', '오늘은 가야 해', '오늘 병원 안 가야 해',
    '오늘 엄마가 병원 가야 해', '오늘 오후 3시 병원 가야 해', '내일 병원 가야 해', '오늘 3분 타이머 켜야 해',
    '오늘 병원 알려줘', '오늘 행복해야 해',
  ]) assert.equal(parseTaskRequest(input, base), null, input);
  assert.equal(isCalendarRequest('오늘 병원 다녀왔어 알려줘'), true);
  assert.equal(isCalendarRequest('오늘 오후 3시 고민 상담'), true);
  const explicitReminder = '오늘 오후 3시 책 읽었어 알려줘';
  assert.equal(isCalendarRequest(explicitReminder), true);
  assert.equal(routeRequest(explicitReminder), 'calendar');
});

test('child checklist keeps parent completion independent and uses only today and overdue pending checks', t => {
  const f = setup(t);
  f.add(); f.add('내일 정리 추가해줘'); f.service.dispose();
  let child = false;
  let now = base;
  let service = new TaskService(f.dir, () => now, () => true, undefined, () => child);
  t.after(() => service.dispose());
  const id = service.records().find(row => row.text === '세탁')!.id;
  const future = service.records().find(row => row.text === '정리')!.id;
  assert.equal(service.addCheck(id, '빨래 널기').ok, false);
  child = true;
  assert.equal(service.checklistsEnabled(), true);
  assert.equal(service.hasRemainingChecks(now), false);
  assert.equal(service.addCheck(future, '필요한 물건 정리').ok, true);
  assert.equal(service.hasRemainingChecks(now), false);
  for (const text of ['   ', '🌿'.repeat(121)]) assert.equal(service.addCheck(id, text).ok, false);
  assert.equal(service.addCheck(id, '  빨래 널기  ').ok, true);
  assert.equal(service.addCheck(id, '오후 8시에 접어 둔 옷 꺼내기 🌿').ok, true);
  assert.equal(service.hasRemainingChecks(now), true);
  const row = service.record(id)!;
  assert.equal(row.checklist?.[0].text, '빨래 널기');
  const [first, second] = row.checklist!;
  assert.equal(service.completeCheck(id, 'unknown').ok, false);
  assert.equal(service.completeCheck(id, first.id).ok, true);
  assert.equal(service.completeCheck(id, first.id).ok, false);

  service.dispose();
  now = new Date(2026, 10, 20, 20).getTime();
  service = new TaskService(f.dir, () => now, () => true, undefined, () => child);
  const summary = buildTodaySummary([], [], now, undefined, service.records(), [], service.checklistsEnabled());
  assert.deepEqual(summary.overdueTasks?.find(item => item.key === `task:${id}`)?.checklist?.map(item => item.done), [true, false]);
  assert.equal(service.hasRemainingChecks(now), true);

  const move = token(service.prepare(id, 'move', '2026-11-21'));
  assert.equal(service.confirm(move).ok, true);
  assert.deepEqual(service.record(id)?.checklist?.map(item => item.id), [first.id, second.id]);
  assert.equal(service.confirm(token(service.prepare(future, 'cancel'))).ok, true);
  assert.equal(service.hasRemainingChecks(now), false);
  now = new Date(2026, 10, 21, 20).getTime();
  assert.equal(service.hasRemainingChecks(now), true);
  assert.equal(service.completeCheck(id, second.id).ok, true);
  assert.equal(service.hasRemainingChecks(now), false);
  assert.equal(service.record(id)?.status, 'pending');
  assert.equal(service.complete(id).ok, true);
  assert.equal(service.addCheck(id, '새 항목').ok, false);
  assert.equal(service.record(id)?.checklist?.length, 2);
});

test('an explicitly snoozed reminder with the same title leaves an independent checklist eligible', t => {
  const f = setup(t);
  let now = base;
  const tasks = new TaskService(f.dir, () => now, () => true, undefined, () => true);
  const reminders = new FollowupService(new FollowupRepository(f.dir), () => now);
  t.after(() => { tasks.dispose(); reminders.dispose(); });
  assert.equal(tasks.confirm(token(tasks.ask('오늘 세탁 추가해 줘'))).ok, true);
  const [task] = tasks.records();
  assert.equal(tasks.addCheck(task.id, '빨래 널기').ok, true);
  const reminder = { kind: 'reminder' as const, id: 'same-title-reminder', title: task.text, dueAt: now };
  reminders.register(reminder);
  assert.equal(reminders.notYet(reminder, 0, 2000), true);
  assert.equal(tasks.hasRemainingChecks(now), true);
  now += 2000;
  assert.equal(reminders.tick().length, 1);
  assert.equal(tasks.hasRemainingChecks(now), true);
  assert.equal(tasks.completeCheck(task.id, tasks.record(task.id)!.checklist![0].id).ok, true);
  assert.equal(tasks.hasRemainingChecks(now), false);
});

test('stale parent changes cannot replace a newly persisted checklist', t => {
  const f = setup(t);
  f.add();
  const child = new TaskService(f.dir, () => base, () => true, undefined, () => true);
  t.after(() => child.dispose());
  const row = f.service.records()[0];
  const cancel = token(f.service.prepare(row.id, 'cancel'));
  assert.equal(child.addCheck(row.id, '가방 챙기기').ok, true);
  assert.equal(f.service.confirm(cancel).ok, false);
  assert.equal(child.record(row.id)?.status, 'pending');
  assert.equal(child.record(row.id)?.checklist?.length, 1);
});

test('adult preparation requires explicit link, previews both dates, and records acceptance and refusal once', t => {
  const f = setup(t);
  let now = base;
  let adult = false;
  const upcoming = (id: string, day: number, title: string): ScheduleRecord => ({
    id, kind: 'reminder', content: title, dueAt: new Date(2026, 10, day, 18).getTime(),
    localDateTime: `2026-11-${day} 18:00`, timeZone: 'Asia/Seoul', utcOffsetMinutes: 540,
    createdAt: base, status: 'pending', reason: null, systemDelivery: 'not-requested', appDisplayed: false, recurrence: null,
  });
  const scheduleRows = [upcoming('schedule-a', 19, '팀 일정'), upcoming('schedule-b', 19, '팀 일정'), upcoming('later', 20, '다른 일정')];
  const service = () => new PreparationService(f.service, () => scheduleRows, () => adult, () => now);
  f.add('내일 검토 문서 추가해줘'); f.add('내일 검토 문서 추가해줘'); f.add('오늘 확인용 추가해줘');
  const [a, b] = f.service.records().filter(row => row.date === '2026-11-19');
  assert.equal(service().links(a.id), null);
  assert.equal(service().setLink(a.id, '', 'schedule-a').ok, false);
  adult = true;
  assert.equal(service().offer(), null);
  assert.equal(service().setLink(a.id, '', 'missing').ok, false);
  assert.equal(service().setLink(a.id, '', 'schedule-a').ok, true);
  assert.equal(service().setLink(a.id, '', 'schedule-b').ok, false, 'a stale link picker cannot replace the link');
  assert.equal(service().setLink(b.id, '', 'schedule-b').ok, true);
  const first = service().offer()!;
  assert.equal(first.taskId, a.id);
  assert.deepEqual([first.from, first.to], ['2026-11-19', '2026-11-18']);
  assert.equal(f.service.record(a.id)?.date, '2026-11-19');
  assert.equal(service().answer(first, false).ok, true);
  f.restart();
  assert.equal(f.service.record(a.id)?.date, '2026-11-19');
  assert.equal(service().answer(first, true).ok, false);
  assert.equal(service().setLink(a.id, 'schedule-a', '').ok, true);
  assert.equal(service().setLink(a.id, '', 'schedule-a').ok, true, 'unlinking does not erase a prior decision');
  const second = service().offer()!;
  assert.equal(second.taskId, b.id);
  assert.equal(service().answer(second, true).ok, true);
  f.restart();
  assert.equal(f.service.record(b.id)?.date, '2026-11-18');
  assert.equal(f.service.records().length, 3);
  assert.equal(service().answer(second, true).ok, false);
  assert.equal(service().offer(), null);
  assert.ok(scheduleRows.every(row => row.status === 'pending'));
});

test('adult preparation expires after midnight and rejects replaced, completed, rescheduled or unlinked targets', t => {
  const f = setup(t);
  let now = base;
  const schedules: ScheduleRecord[] = [];
  const service = new PreparationService(f.service, () => schedules, () => true, () => now);
  f.add('내일 시험 문서 추가해줘');
  const task = f.service.records()[0];
  function schedule(content = '일정'): ScheduleRecord {
    const parsed = parseSchedule('selected', '내일 오후 3시 일정 리마인더', base, { child: true });
    assert.ok(parsed.ok);
    const { recurrence: _unused, ...draft } = parsed.draft;
    return { ...draft, content, createdAt: base, status: 'pending', reason: null, systemDelivery: 'not-requested',
      appDisplayed: false, recurrence: null };
  }
  schedules.push(schedule());
  assert.ok(service.setLink(task.id, '', 'selected').ok);
  const offer = service.offer()!;
  now = new Date(2026, 10, 19).getTime();
  assert.equal(service.answer(offer, true).ok, false);
  now = base;
  schedules[0] = { ...schedule(), dueAt: offer.dueAt + 3600000 };
  assert.equal(service.answer(offer, true).ok, false);
  schedules[0] = schedule('바뀐 일정');
  assert.equal(service.answer(offer, false).ok, false);
  schedules[0] = { ...schedule(), status: 'cancelled' };
  assert.equal(service.answer(offer, true).ok, false);
  schedules[0] = schedule();
  assert.equal(service.setLink(task.id, 'selected', '').ok, true);
  assert.equal(service.answer(offer, true).ok, false);
  assert.equal(service.setLink(task.id, '', 'selected').ok, true);
  assert.equal(f.service.complete(task.id).ok, true);
  assert.equal(service.answer(offer, true).ok, false);
  assert.equal(f.service.record(task.id)?.date, '2026-11-19');
});

test('tomorrow applies to the schedule, and the offer displays the actual pending task date', t => {
  const f = setup(t);
  f.at(new Date(2026, 10, 17, 17).getTime());
  f.add('오늘 제출 자료 추가해줘');
  f.at(base);
  f.add('모레 발표 자료 추가해줘');
  f.add('오늘 확인용 자료 추가해줘');
  const rows = ['late', 'future', 'today'].map((id, index): ScheduleRecord => ({
    id, kind: 'reminder', content: id, dueAt: new Date(2026, 10, 19, 10 + index).getTime(),
    localDateTime: `2026-11-19 ${10 + index}:00`, timeZone: 'Asia/Seoul', utcOffsetMinutes: 540,
    createdAt: base, status: 'pending', reason: null, systemDelivery: 'not-requested', appDisplayed: false, recurrence: null,
  }));
  const service = new PreparationService(f.service, () => rows, () => true, () => base);
  const [late, future, today] = ['제출 자료', '발표 자료', '확인용 자료'].map(title =>
    f.service.records().find(task => task.text === title)!);
  assert.ok(service.setLink(late.id, '', 'late').ok);
  assert.ok(service.setLink(future.id, '', 'future').ok);
  assert.ok(service.setLink(today.id, '', 'today').ok);
  const lateOffer = service.offer()!;
  assert.deepEqual([lateOffer.taskId, lateOffer.from, lateOffer.to], [late.id, '2026-11-17', '2026-11-18']);
  assert.ok(service.answer(lateOffer, true).ok);
  const futureOffer = service.offer()!;
  assert.deepEqual([futureOffer.taskId, futureOffer.from, futureOffer.to], [future.id, '2026-11-20', '2026-11-18']);
  assert.ok(service.answer(futureOffer, true).ok);
  assert.equal(service.offer(), null, 'a task already dated today is not suggested');
  assert.ok(f.service.records().every(task => task.date === '2026-11-18'));
});
