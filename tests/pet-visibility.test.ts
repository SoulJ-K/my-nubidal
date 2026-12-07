import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { PetVisibility, noticeVisibilityKey } from '../src/pet/pet-visibility';
import { PetVisibilityRepository } from '../src/storage/pet-visibility-repository';
import { loadOrCreateEgg, petDatabasePath } from '../src/storage/pet-repository';
import { FollowupRepository } from '../src/storage/followup-repository';
import { FollowupService } from '../src/assistant/followup';

test('식사와 알림이 겹치면 마지막 이유까지 표시하고, 수동 숨김은 현재 이유만 막는다', () => {
  const writes: boolean[] = [];
  const visibility = new PetVisibility(false, hidden => writes.push(hidden));
  assert.equal(visibility.update([]), true);
  visibility.setHidden(true);
  assert.equal(visibility.update([]), false);
  assert.equal(visibility.update(['food:1']), true);
  assert.equal(visibility.update(['meal:1', 'alarm:0']), true);
  visibility.setHidden(true);
  assert.equal(visibility.update(['meal:1', 'alarm:0']), false);
  assert.equal(visibility.update(['meal:1', 'alarm:0', 'timer:0']), true);
  assert.equal(visibility.allows('alarm:0'), false);
  assert.equal(visibility.allows('timer:0'), true);
  assert.equal(visibility.update(['meal:1', 'alarm:0']), false);
  assert.equal(visibility.update(['alarm:0', 'food:2']), true);
  assert.equal(visibility.update(['food:2']), true);
  assert.equal(visibility.update([]), false);
  visibility.setHidden(false);
  assert.equal(visibility.update([]), true);
  assert.deepEqual(writes, [true, false], '임시 등장은 저장하지 않음');
});

test('저장 실패는 현재 표시 선택을 바꾸지 않는다', () => {
  const visibility = new PetVisibility(false, () => { throw new Error('synthetic'); });
  assert.throws(() => visibility.setHidden(true));
  assert.equal(visibility.hidden, false);
  assert.equal(visibility.update([]), true);
});

test('자동 표시가 끝난 뒤 다시 숨고 다음 식사·동시 알림은 각각 놓치지 않는다', () => {
  const visibility = new PetVisibility(true);
  assert.equal(visibility.update(['food:1']), true);
  assert.equal(visibility.update(['meal:1']), true);
  assert.equal(visibility.update(['meal:1', 'alarm:a:0', 'alarm:b:0']), true);
  assert.equal(visibility.update(['alarm:a:0', 'alarm:b:0']), true, '식사 종료로 알람까지 숨기지 않음');
  assert.equal(visibility.update(['alarm:b:0']), true, '한 알람 처리로 나머지까지 숨기지 않음');
  assert.equal(visibility.update([]), false);
  assert.equal(visibility.update(['food:2']), true, '다음 먹이 기회');
  visibility.setHidden(true);
  assert.equal(visibility.update(['food:2']), false);
  assert.equal(visibility.update([]), false);
  assert.equal(visibility.update(['food:3']), true, '지나친 먹이를 다음 기회까지 계속 막지 않음');
});

test('설정이 없는 기존 펫은 표시하며 읽기로 저장소를 바꾸지 않고 재생성해도 숨김을 기억한다', t => {
  const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-visibility-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const pet = loadOrCreateEgg(directory);
  const before = readFileSync(petDatabasePath(directory));
  const store = new PetVisibilityRepository(directory);
  assert.equal(store.read(), false);
  assert.deepEqual(readFileSync(petDatabasePath(directory)), before);
  store.save(true);
  assert.equal(new PetVisibilityRepository(directory).read(), true);
  assert.deepEqual(loadOrCreateEgg(directory), pet);
  store.save(false);
  assert.equal(new PetVisibilityRepository(directory).read(), false);
  const db = new DatabaseSync(petDatabasePath(directory));
  db.exec('DROP TABLE pet_visibility; CREATE TABLE pet_visibility(singleton INTEGER, hidden INTEGER); INSERT INTO pet_visibility VALUES(1,2)');
  db.close();
  assert.throws(() => store.read(), /PET_VISIBILITY_INVALID/);
});

test('숨겨도 알림·응답·전달 기록은 그대로이며 다음 재알림 회차는 다시 표시한다', t => {
  const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-visibility-followup-'));
  let now = 1_000_000;
  const results = new FollowupService(new FollowupRepository(directory), () => now);
  t.after(() => { results.dispose(); rmSync(directory, { recursive: true, force: true }); });
  const key = { kind: 'alarm' as const, id: 'synthetic-a' };
  results.register({ ...key, title: '합성 알람', dueAt: now });
  const visibility = new PetVisibility(true);
  const update = () => visibility.update(results.records().filter(row => row.status === 'active' && row.rounds[row.round].answer === null).map(noticeVisibilityKey));
  assert.equal(update(), true);
  results.openCard(key);
  const before = structuredClone(results.records());
  visibility.setHidden(true);
  assert.equal(update(), false);
  assert.equal(results.card(undefined, row => visibility.allows(noticeVisibilityKey(row))), null);
  assert.deepEqual(results.records(), before, '숨기기는 확인·완료·재알림을 쓰지 않음');
  visibility.reveal(noticeVisibilityKey(results.records()[0]));
  assert.equal(update(), true, '배너를 직접 누르면 같은 회차를 다시 볼 수 있음');
  assert.equal(results.notYet(key, 0, 60_000), true);
  assert.equal(update(), false);
  now += 60_000;
  assert.equal(results.tick().length, 1);
  assert.equal(update(), true);
  assert.equal(results.records()[0].round, 1);
  assert.equal(results.records()[0].rounds[1].acknowledgedAt, null);
  results.done(key, 1);
  assert.equal(update(), false);
});
