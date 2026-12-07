import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FollowupService, freshSnoozeDue, MISSED_AFTER_MS } from '../src/assistant/followup';
import { FollowupRepository, followupDatabasePath } from '../src/storage/followup-repository';
import { TimerRepository, timerDatabasePath } from '../src/storage/timer-repository';
import { ScheduleRepository, scheduleDatabasePath } from '../src/storage/schedule-repository';
const key={kind:'timer' as const,id:'a'};
function fixture(t:test.TestContext) {
  const dir=mkdtempSync(path.join(tmpdir(),'followup-'));let now=1800000000000;
  let store:FollowupRepository;
  const create=()=>new FollowupService(store=new FollowupRepository(dir),()=>now);
  let service=create();
  t.after(()=>{service.dispose();rmSync(dir,{recursive:true,force:true});});
  return {dir,get service(){return service;},get store(){return store;},get now(){return now;},
    advance(ms:number){now+=ms;},restart(){service.dispose();service=create();},
    register(id='a',kind:'timer'|'alarm'|'reminder'='timer'){return service.register({kind,id,title:id,dueAt:now});}};
}
test('first processing, not system visibility, starts the two-minute card wait; receipt is not completion',t=>{
  for(const state of ['failed','unknown','shown'] as const){
    const f=fixture(t);f.register();f.service.delivery(key,0,state);
    f.advance(119999);assert.equal(f.service.card(),null);f.advance(1);assert.equal(f.service.card()!.item.id,'a');
    assert.equal(f.service.attention().level,0);assert.equal(f.service.acknowledge(key,0),true);
    assert.equal(f.service.records()[0].status,'active');assert.equal(f.service.records()[0].notYetCount,0);
  }
});
test('a round first processed over a minute late (app closed, Mac asleep) opens its card at once; within the minute it waits two minutes',t=>{
  const f=fixture(t);
  for(const kind of ['timer','alarm','reminder'] as const)
    f.service.register({kind,id:`missed-${kind}`,title:kind,dueAt:f.now-MISSED_AFTER_MS-1});
  f.service.register({kind:'alarm',id:'edge',title:'edge',dueAt:f.now-MISSED_AFTER_MS});
  assert.equal(f.service.card()!.item.id,'missed-alarm');assert.equal(f.service.card()!.remainingCount,3);
  for(const row of f.service.records()) assert.equal(row.cardAt,row.id==='edge' ? f.now+120000 : f.now,row.id);
  assert.ok(f.service.records().every(row=>row.round===0&&row.notYetCount===0),'catching up adds no reminder round or urgency');
  f.restart();assert.equal(f.service.card()!.item.id,'missed-alarm','the opened card survives a restart');
  assert.equal(f.service.done({kind:'alarm',id:'missed-alarm'},0),true);assert.equal(f.service.card()!.item.id,'missed-reminder');
});
test('explicit receipt opens clicked card first and responses continue oldest eligible item separately',t=>{
  const f=fixture(t);f.register();f.advance(10);f.register('b','alarm');f.advance(120000);
  assert.equal(f.service.card()!.item.id,'a');f.service.acknowledge({kind:'alarm',id:'b'},0);
  assert.equal(f.service.card()!.item.id,'b');assert.equal(f.service.card()!.remainingCount,1);
  f.service.done({kind:'alarm',id:'b'},0);assert.equal(f.service.card()!.item.id,'a');
  assert.equal(f.service.records().find(r=>r.id==='a')!.status,'active');
});
test('same id across schedule kinds is isolated and legacy acknowledgements never revive',t=>{
  const f=fixture(t);f.register();const legacy=f.service.register({kind:'alarm',id:'a',title:'old',dueAt:f.now-1000000},{legacyAcknowledged:true});
  assert.equal(legacy.status,'legacy');assert.equal(legacy.acknowledgedAt,null,'no invented historical acknowledgement timestamp');
  assert.equal(f.service.openCard({kind:'alarm',id:'a'}),false);f.advance(120000);f.restart();
  assert.equal(f.service.card()!.item.kind,'timer');assert.equal(f.service.card()!.remainingCount,0);
  assert.deepEqual(f.service.attention(),{holdLife:false,level:0,intervalSeconds:60});
});
test('not-yet changes once per round; explicit repeated postponements strengthen 1→2 and 60→45→30→15 only',t=>{
  const f=fixture(t);f.register();assert.equal(f.service.notYet(key,0,300000),true);
  assert.equal(f.service.notYet(key,0,300000),false);assert.equal(f.service.card(),null);
  assert.deepEqual(f.service.attention(),{holdLife:true,level:1,intervalSeconds:60});
  for(const [index,interval] of [60,45,30,15,15].entries()){
    f.advance(300000);const notices=f.service.tick();assert.equal(notices.length,1);assert.equal(notices[0].round,index+1);
    assert.ok(f.service.card());assert.equal(f.service.notYet(key,index,300000),false,'stale button cannot answer new round');
    assert.equal(f.service.notYet(key,index+1,300000),true);
    assert.deepEqual(f.service.attention(),{holdLife:true,level:2,intervalSeconds:interval});
    f.restart();assert.equal(f.service.attention().intervalSeconds,interval);
  }
  const before=f.service.attention();f.advance(10000000);f.service.tick();f.advance(10000000);f.service.tick();assert.deepEqual(f.service.attention(),before);
});
test('restart emits one overdue reminder per schedule, opens immediately and retains prior rounds and strength',t=>{
  const f=fixture(t);f.register();f.service.notYet(key,0,300000);f.advance(99999999);f.restart();
  const notices=f.service.tick();assert.equal(notices.length,1);assert.equal(notices[0].reason,'recovered');assert.ok(f.service.card());
  assert.equal(f.service.records()[0].rounds.length,2);assert.equal(f.service.records()[0].rounds[0].answer,'not-yet');
  assert.deepEqual(f.service.tick(),[]);f.restart();assert.deepEqual(f.service.tick(),[]);assert.equal(f.service.records()[0].rounds[1].delivery,'unknown');
  assert.equal(f.service.attention().level,1);
});
test('the existing fresh due cue is batched and leaves the baby attention path available', t => {
  const f = fixture(t);
  const alarm = { kind: 'alarm' as const, id: 'water' };
  const reminder = { kind: 'reminder' as const, id: 'tea' };
  for (const item of [key, alarm, reminder]) f.register(item.id, item.kind);
  assert.equal(freshSnoozeDue(f.service.tick(), f.now), false, 'initial rounds do not create a cue');
  for (const item of [key, alarm, reminder]) assert.equal(f.service.notYet(item, 0, 1000), true);
  assert.deepEqual(f.service.attention([], true), { holdLife: false, level: 0, intervalSeconds: 60 });
  assert.equal(f.service.attention([{ ...alarm, status: 'pending', dueAt: f.now + 1000 }], true).holdLife, true);
  assert.equal(f.service.attention().level, 1);
  f.advance(999);
  assert.equal(freshSnoozeDue(f.service.tick(), f.now), false);
  f.advance(1);
  const batch = f.service.tick();
  assert.equal(batch.length, 3);
  assert.equal(freshSnoozeDue(batch, f.now), true);
  assert.equal(freshSnoozeDue(batch, f.now + MISSED_AFTER_MS + 1), false);
  assert.equal(freshSnoozeDue(f.service.tick(), f.now), false);
  assert.equal(f.service.notYet(alarm, 1, 1000), true);
  f.advance(1000);
  assert.equal(freshSnoozeDue(f.service.tick(), f.now), true, 'a second explicit snooze earns its own round');
  assert.equal(f.service.notYet(reminder, 1, 1000), true);
  f.advance(1000);
  f.restart();
  const recovered = f.service.tick();
  assert.equal(recovered[0].reason, 'recovered');
  assert.equal(freshSnoozeDue(recovered, f.now), false);
});
test('child scene events follow durable explicit answers by reminder and never replay on due or restart', t => {
  const f = fixture(t);
  let now = f.now;
  const reminder = { kind: 'reminder' as const, id: 'a' };
  const events: { kind: string; id: string; count: number }[] = [];
  const open = () => new FollowupService(new FollowupRepository(f.dir), () => now, undefined, (subject, count) => {
    assert.equal(f.store.get(subject)?.notYetCount, count, 'notification comes after persistence');
    events.push({ ...subject, count });
  });
  let service = open();
  try {
    for (const subject of [key, reminder]) service.register({ ...subject, title: '같은 제목', dueAt: now });
    assert.equal(service.notYet(reminder, 0, 0), false);
    assert.equal(service.notYet(reminder, 0, 1000), true);
    assert.equal(service.notYet(reminder, 0, 1000), false, 'duplicate action');
    assert.equal(service.notYet(key, 0, 1000), true);
    now += 1000;
    service.dispose();
    service = open();
    assert.equal(service.tick().length, 2);
    assert.equal(service.notYet(reminder, 0, 1000), false, 'stale result card');
    assert.equal(service.notYet(reminder, 1, 1000), true);
    assert.equal(service.done(reminder, 1), true);
    assert.equal(service.awaitingResult(reminder), false);
    assert.equal(service.awaitingResult(key), true);
    assert.deepEqual(events, [{ ...reminder, count: 1 }, { ...key, count: 1 }, { ...reminder, count: 2 }]);
  } finally { service.dispose(); }
});
test('done undo restores own reminder and attention only for five seconds; cancellation invalidates undo and stale responses',t=>{
  const f=fixture(t);f.register();f.service.notYet(key,0,300000);f.service.done(key,0);
  assert.equal(f.service.attention().holdLife,false);f.advance(4999);f.restart();assert.equal(f.service.undo(key),true);
  assert.equal(f.service.attention().level,1);assert.equal(f.service.records()[0].rounds[0].answer,'not-yet');
  f.service.done(key,0);f.advance(5000);assert.equal(f.service.undo(key),false);
  assert.equal(f.service.cancel(key),true);assert.equal(f.service.undo(key),false);
  assert.equal(f.service.openCard(key,0),false);assert.equal(f.service.notYet(key,0,1),false);
  f.advance(1000000);assert.deepEqual(f.service.tick(),[]);
});
test('done before answer undo reopens card; invalid delays and duplicate completion do not mutate state',t=>{
  const f=fixture(t);f.register();f.service.openCard(key);const before=f.service.records();
  for(const delay of [0,-1,NaN,Infinity,0.5,Number.MAX_SAFE_INTEGER])assert.equal(f.service.notYet(key,0,delay),false);
  assert.deepEqual(f.service.records(),before);assert.equal(f.service.done(key,0),true);assert.equal(f.service.done(key,0),false);
  assert.equal(f.service.undo(key),true);assert.ok(f.service.card());assert.equal(f.service.notYet(key,0,1000),true);
});
test('multiple schedules use strongest single stage and shortest interval; paused timer does not hold life',t=>{
  const f=fixture(t);f.register();f.register('b','reminder');f.service.notYet(key,0,1000);
  f.advance(1000);f.service.tick();f.service.notYet(key,1,1000);f.service.notYet({kind:'reminder',id:'b'},0,1000);
  assert.deepEqual(f.service.attention(),{holdLife:true,level:2,intervalSeconds:60});f.service.done(key,1);
  assert.equal(f.service.attention().level,1);f.service.cancel({kind:'reminder',id:'b'});
  assert.equal(f.service.attention([{...key,status:'paused',dueAt:f.now+1000,remainingMs:1000}]).holdLife,false);
  for(const remainingMs of [179000,180000,181000])assert.equal(f.service.attention([{...key,status:'pending',dueAt:f.now+1000000,remainingMs}]).holdLife,remainingMs<=180000);
  assert.equal(f.service.attention([{kind:'alarm',id:'date',status:'pending',dueAt:f.now+1000}]).holdLife,true);
});
test('failed writes never publish a done result or consume reminder batches partially',t=>{
  const f=fixture(t);f.register();f.register('b');f.service.notYet(key,0,1000);f.service.notYet({...key,id:'b'},0,1000);
  const save=f.store.save.bind(f.store);let saves=0;
  f.store.save=()=>{throw Error('synthetic write failure');};assert.throws(()=>f.service.done(key,0),/synthetic/);assert.equal(f.service.records()[0].status,'active');
  f.store.save=r=>{if(++saves===2)throw Error('batch write failure');save(r);};f.advance(1000);
  assert.throws(()=>f.service.tick(),/batch write failure/);assert.ok(f.service.records().every(r=>r.round===0));
  f.store.save=save;assert.equal(f.service.tick().length,2);
});
test('followup storage does not rewrite original timer/schedule files and rejects corrupt files without replacing them',t=>{
  const f=fixture(t);new TimerRepository(f.dir).close();new ScheduleRepository(f.dir).close();
  const files=[timerDatabasePath(f.dir),scheduleDatabasePath(f.dir)],before=files.map(file=>readFileSync(file));
  f.register();f.service.notYet(key,0,1000);f.advance(1000);f.service.tick();f.restart();
  files.forEach((file,i)=>assert.deepEqual(readFileSync(file),before[i]));f.service.dispose();
  writeFileSync(followupDatabasePath(f.dir),'preserve corrupt');assert.throws(()=>new FollowupRepository(f.dir),/FOLLOWUP_STORAGE_INVALID/);
  assert.equal(readFileSync(followupDatabasePath(f.dir),'utf8'),'preserve corrupt');
});
test('keyed lookup reads one row: same id across kinds stays separate, missing keys are undefined, other rows are not rescanned',t=>{
  const f=fixture(t);f.register('a','timer');f.register('a','alarm');f.register('b','reminder');
  assert.deepEqual(f.store.get({kind:'alarm',id:'a'}),f.store.all().find(r=>r.kind==='alarm'&&r.id==='a'));
  assert.equal(f.store.get({kind:'alarm',id:'a'})!.kind,'alarm');
  assert.equal(f.store.get({kind:'reminder',id:'zzz'}),undefined);
  // Damage an unrelated row behind the repository: a keyed read of a healthy row must not depend on it.
  const { DatabaseSync }=require('node:sqlite') as typeof import('node:sqlite');
  const raw=new DatabaseSync(followupDatabasePath(f.dir));raw.prepare("UPDATE followups SET document='{\"bad\":1}' WHERE key LIKE 'reminder%'").run();raw.close();
  assert.equal(f.store.get({kind:'timer',id:'a'})!.id,'a');
  assert.throws(()=>f.store.get({kind:'reminder',id:'b'}),/FOLLOWUP_STORAGE_INVALID/);
  assert.throws(()=>f.store.all(),/FOLLOWUP_STORAGE_INVALID/);
});
