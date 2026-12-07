import assert from 'node:assert/strict';
import test from 'node:test';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { becomeChild, careDayCount, childReadiness, DEFAULT_CHILD_READINESS_POLICY as P, initialGrowth, localDay, markChildReady, validateGrowth, type Growth } from '../src/pet/growth';
import { hatchScenes } from '../src/pet/lifecycle';
import { BabyLifeRepository } from '../src/storage/baby-life-repository';
import { GrowthRepository } from '../src/storage/growth-repository';
import { LifecycleRepository } from '../src/storage/lifecycle-repository';
import { loadOrCreateEgg, petDatabasePath } from '../src/storage/pet-repository';
import { QueryPhraseService } from '../src/assistant/query-phrases';
import { createSnapshot, snapshotDirectory } from '../src/storage/snapshots';

const DAY = 24 * 60 * 60 * 1000;
const policy = { namePolicy: { trim: true, maxCodePoints: 20 }, developmentTrigger: true };
function workspace(t: test.TestContext) {
  const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-growth-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}
function hatch(directory: string) {
  const lifecycle = new LifecycleRepository(directory, policy);
  let s = lifecycle.apply(0, { type: 'prepare' });
  for (const scene of hatchScenes) s = lifecycle.apply(s.revision, { type: 'witness', scene });
  lifecycle.apply(s.revision, { type: 'name', name: '별' }); lifecycle.close();
}
/** A named baby on the newest format; returns its naming instant (baby time zero). */
function seed(t: test.TestContext) {
  const directory = workspace(t);
  hatch(directory);
  const baby = new BabyLifeRepository(directory);
  const start = baby.read()!.observedAtMs; baby.close();
  return { directory, start };
}
function insert(directory: string, table: 'baby_experience' | 'baby_social_experience', kind: string, atMs: number) {
  const db = new DatabaseSync(petDatabasePath(directory));
  try { db.prepare(`INSERT INTO ${table}(kind, at_ms) VALUES(?, ?)`).run(kind, atMs); } finally { db.close(); }
}
const readyAt = (directory: string, at: number) => {
  const growth = new GrowthRepository(directory, () => at);
  try { return growth.prepareIfReady()!.readyAtMs; } finally { growth.close(); }
};

test('query phrases require confirmation, survive restart and backup, and reject a stale duplicate', t => {
  const { directory, start } = seed(t);
  const now = () => start + 22 * DAY;
  const growth = new GrowthRepository(directory, now);
  const second = new GrowthRepository(directory, now);
  t.after(() => { growth.close(); second.close(); });
  const phrases = new QueryPhraseService(growth, () => growth.read()?.stage === 'child', now);
  assert.equal(phrases.preview('Solar Board', '이번 주 일정').kind, 'error');
  growth.prepareIfReady(); growth.becomeChild();
  assert.equal(growth.read()?.queryPhrases, undefined);
  const draft = phrases.preview('Ｓｏｌａｒ   Board？', '이번 주 일정');
  assert.ok(draft.kind === 'confirm');
  assert.equal(phrases.resolve('solar board'), null);
  assert.equal(phrases.confirm('invalid').kind, 'error');
  assert.equal(phrases.preview('계좌 123456', '이번 주 일정').kind, 'error');
  assert.equal(phrases.confirm(draft.token).kind, 'error');
  assert.equal(phrases.preview('Solar Board', '파일 삭제').kind, 'error');
  assert.equal(phrases.preview('x'.repeat(49), '오늘 일정').kind, 'error');
  const concurrent = new QueryPhraseService(second, () => true, now);
  const firstDraft = phrases.preview('Solar Board', '이번 주 일정');
  const secondDraft = concurrent.preview('solar board', '오늘 일정');
  assert.ok(firstDraft.kind === 'confirm' && secondDraft.kind === 'confirm');
  assert.equal(phrases.confirm(firstDraft.token).kind, 'list');
  assert.equal(phrases.confirm(firstDraft.token).kind, 'error', 'a confirmation can be used once');
  assert.equal(concurrent.confirm(secondDraft.token).kind, 'error');
  assert.equal(concurrent.resolve('  solar   BOARD！'), '이번 주 일정');
  assert.equal(concurrent.resolve('Solar Board 먼저'), null);
  const copied = createSnapshot(directory, 'quit', now(), 'query-phrase-test');
  const snapshot = new GrowthRepository(path.join(snapshotDirectory(directory), copied));
  try { assert.deepEqual(snapshot.read()?.queryPhrases, [{ phrase: 'Solar Board', target: '이번 주 일정' }]); }
  finally { snapshot.close(); }
  assert.equal(phrases.remove('Solar Board', '오늘 일정').kind, 'list');
  assert.equal(phrases.resolve('solar board'), '이번 주 일정');
  assert.equal(phrases.remove('Solar Board', '이번 주 일정').kind, 'list');
  assert.equal(concurrent.resolve('solar board'), null);
});

test('teaching sentences resolve only to the supported lookups and reserve command forms', t => {
  const { directory, start } = seed(t);
  const growth = new GrowthRepository(directory, () => start + 22 * DAY);
  t.after(() => growth.close());
  const phrases = new QueryPhraseService(growth, () => growth.read()?.stage === 'child', () => start);
  assert.equal(phrases.teach('내가 오늘 브리핑이라고 하면 오늘 일정 보여줘'), null);
  growth.prepareIfReady(); growth.becomeChild();
  for (const [sentence, phrase, target] of [
    ['내가 오늘 브리핑이라고 하면 오늘 일정 보여줘', '오늘 브리핑', '오늘 일정'],
    ['내가 「이번 주 브리핑」이라고 하면 이번 주 일정을 보여 주세요!', '이번 주 브리핑', '이번 주 일정'],
    ['내가 프로젝트 일정이라고 하면 남은 할 일 알려줘', '프로젝트 일정', '남은 할 일'],
  ] as const) {
    const draft = phrases.teach(sentence);
    assert.ok(draft?.kind === 'confirm');
    assert.deepEqual(draft.item, { phrase, target });
    assert.equal(phrases.resolve(phrase + '?'), null);
    assert.equal(phrases.confirm(draft.token).kind, 'list');
    assert.equal(phrases.resolve(phrase), target);
    assert.equal(phrases.resolve(phrase + '？'), target);
  }
  assert.equal(phrases.resolve('이번주 브리핑'), '이번 주 일정');
  assert.equal(phrases.preview('이번주 브리핑', '오늘 일정').kind, 'error');
  growth.changeQueryPhrases(() => [{ phrase: '이번주 브리핑', target: '이번 주 일정' }]);
  assert.equal(phrases.resolve('이번 주 브리핑'), '이번 주 일정');
  growth.changeQueryPhrases(rows => [...rows, { phrase: '이번 주 브리핑', target: '오늘 일정' }]);
  assert.equal(phrases.resolve('이번주 브리핑'), '이번 주 일정');
  assert.equal(phrases.resolve('이번 주 브리핑'), '오늘 일정');
  assert.equal(phrases.resolve('이번주브리핑'), null);
  assert.equal(phrases.teach('내가 호출이라고 하면 3분 타이머')?.kind, 'error');
  assert.equal(phrases.teach('친구가 출발이라고 하면 나도 갈 거야'), null);
  for (const command of [
    'Finder 켜', 'Finder 띄워 줘', '문서 꺼 줄래요', '30분 조용히', '이제는 괜찮아요',
    '금요일 반복 회의 여섯 시로 옮겨 줄래요', '이번 회차부터 계속', '오늘 일정', '이번 주 일정 보여줘',
  ]) {
    assert.equal(phrases.preview(command, '오늘 일정').kind, 'error', command);
    assert.equal(phrases.resolve(command + '?'), null, command);
  }
});

test('policy: 21 days with no care, one day off per day together, never under 14 days', () => {
  assert.deepEqual([P.baseMs, P.reductionPerDayMs, P.maxReductionMs], [21 * DAY, DAY, 7 * DAY]);
  // D-023: time alone always makes the baby ready.
  assert.equal(childReadiness(21 * DAY - 1, 0).ready, false);
  assert.equal(childReadiness(21 * DAY, 0).ready, true);
  assert.equal(childReadiness(18 * DAY, 3).ready, true);
  assert.equal(childReadiness(18 * DAY - 1, 3).ready, false);
  for (const days of [7, 8, 30, Number.MAX_SAFE_INTEGER]) {
    assert.equal(childReadiness(14 * DAY - 1, days).ready, false, `${days}`);
    assert.deepEqual(childReadiness(14 * DAY, days), { ready: true, reductionMs: 7 * DAY, requiredMs: 14 * DAY });
  }
  for (const bad of [{ ...P, maxReductionMs: P.baseMs }, { ...P, baseMs: 0 }, { ...P, reductionPerDayMs: -1 }, { ...P, baseMs: 1.5 }]) {
    assert.throws(() => childReadiness(0, 0, bad), /INVALID_GROWTH_POLICY/);
  }
  for (const [elapsed, days] of [[-1, 0], [0, -1], [0.5, 0], [0, Number.NaN]]) assert.throws(() => childReadiness(elapsed, days), /INVALID_GROWTH_EVIDENCE/);
});

test('care is counted once per device-local day', () => {
  const noon = new Date(2026, 9, 20, 12).getTime();
  assert.equal(careDayCount([noon, noon + 60_000, noon + 3 * 60 * 60 * 1000]), 1);
  assert.equal(careDayCount([noon, noon + DAY, noon + 2 * DAY, noon + DAY]), 3);
  assert.equal(careDayCount([]), 0);
  assert.equal(localDay(noon), '2026-10-20');
  assert.throws(() => careDayCount([-1]), /INVALID_GROWTH_EVIDENCE/);
});

test('readiness is kept once found and only an explicit step makes a child', () => {
  const start = initialGrowth();
  validateGrowth(start);
  assert.throws(() => becomeChild(start, 10), /GROWTH_NOT_READY/);
  const ready = markChildReady(start, 10);
  assert.deepEqual(ready, { stage: 'baby', readyAtMs: 10, childSinceMs: null, revision: 1 });
  assert.equal(markChildReady(ready, 99), ready);
  const child = becomeChild(ready, 20);
  assert.deepEqual(child, { stage: 'child', readyAtMs: 10, childSinceMs: 20, revision: 2 });
  assert.equal(becomeChild(child, 30), child);
  validateGrowth(child);
  const invalid: unknown[] = [null, { ...start, stage: 'teen' }, { ...start, childSinceMs: 5 }, { ...child, readyAtMs: null },
    { ...child, childSinceMs: 5 }, { ...ready, revision: 0 }, { ...child, revision: 1 }, { ...start, readyAtMs: -1 }];
  for (const state of invalid) assert.throws(() => validateGrowth(state as Growth), /INVALID_GROWTH/);
});

test('a baby with no care becomes ready at 21 days of baby time, counting time the app was closed', t => {
  const { directory, start } = seed(t);
  const growth = new GrowthRepository(directory, () => start + 21 * DAY - 1);
  assert.deepEqual(growth.read(), initialGrowth());
  assert.equal(growth.prepareIfReady()!.readyAtMs, null);
  growth.close();
  // Nothing ticked baby life in between: the closed-app gap still counts.
  assert.equal(readyAt(directory, start + 21 * DAY), start + 21 * DAY);
  // Kept across reopen, never moved by a later check, and the hatch record is untouched.
  assert.equal(readyAt(directory, start + 40 * DAY), start + 21 * DAY);
  assert.equal(loadOrCreateEgg(directory).stage, 'baby');
  const lifecycle = new LifecycleRepository(directory, policy);
  assert.equal(lifecycle.read().name, '별'); lifecycle.close();
});

test('days the user started something shorten the wait; solo play, sleep and meals do not', t => {
  const { directory, start } = seed(t);
  let now = start;
  const baby = new BabyLifeRepository(directory, () => now);
  // A burst of clicks on day 0 (past the 30-second care cooldown) is one day.
  for (const offset of [0, 31_000, 62_000, 93_000]) { now = start + 60 * 60 * 1000 + offset; baby.apply({ type: 'touch' }); }
  now = start + DAY + 60 * 60 * 1000; baby.apply({ type: 'praise' });
  baby.close();
  insert(directory, 'baby_social_experience', 'cursor_play', start + 2 * DAY + 60 * 60 * 1000);
  // Automatic records on four more days must not count.
  for (let day = 3; day < 7; day++) {
    insert(directory, 'baby_social_experience', 'orb_play', start + day * DAY);
    insert(directory, 'baby_experience', 'sleep_completed', start + day * DAY);
    insert(directory, 'baby_experience', 'meal_finished', start + day * DAY);
  }
  const db = new DatabaseSync(petDatabasePath(directory), { readOnly: true });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM baby_experience WHERE kind='touch'").get()!.n, 4);
  db.close();
  // Three days together: 18 days.
  assert.equal(readyAt(directory, start + 18 * DAY - 1), null);
  assert.equal(readyAt(directory, start + 18 * DAY), start + 18 * DAY);
});

test('food, sleep touches, reunions and repeated touches are days together too; seven or more give the 14-day floor', t => {
  const { directory, start } = seed(t);
  const kinds: Array<['baby_experience' | 'baby_social_experience', string]> = [['baby_experience', 'food_offered'], ['baby_experience', 'sleep_touch'],
    ['baby_social_experience', 'reunion'], ['baby_social_experience', 'repeated_touch'], ['baby_experience', 'touch'],
    ['baby_social_experience', 'praise'], ['baby_social_experience', 'cursor_play'], ['baby_experience', 'touch'], ['baby_experience', 'touch']];
  kinds.forEach(([table, kind], day) => insert(directory, table, kind, start + day * DAY + 1000));
  assert.equal(readyAt(directory, start + 14 * DAY - 1), null);
  assert.equal(readyAt(directory, start + 14 * DAY), start + 14 * DAY);
});

test('becoming a child needs stored readiness, survives reopen and leaves baby life working', t => {
  const { directory, start } = seed(t);
  let growth = new GrowthRepository(directory, () => start + DAY);
  assert.throws(() => growth.becomeChild(), /GROWTH_NOT_READY/);
  assert.equal(growth.read()!.stage, 'baby'); growth.close();
  readyAt(directory, start + 21 * DAY);
  growth = new GrowthRepository(directory, () => start + 22 * DAY);
  assert.deepEqual(growth.becomeChild(), { stage: 'child', readyAtMs: start + 21 * DAY, childSinceMs: start + 22 * DAY, revision: 2 });
  growth.close();
  growth = new GrowthRepository(directory, () => start + 30 * DAY);
  assert.equal(growth.read()!.stage, 'child'); assert.equal(growth.becomeChild().childSinceMs, start + 22 * DAY); growth.close();
  // Same pet: the hatch stage and baby-life paths are unchanged for a child.
  assert.equal(loadOrCreateEgg(directory).stage, 'baby');
  const baby = new BabyLifeRepository(directory, () => start + 30 * DAY);
  assert.equal(baby.apply({ type: 'tick' }).elapsedMs, 30 * DAY); baby.apply({ type: 'praise' }); baby.close();
});

test('a failed growth write changes nothing', t => {
  const { directory, start } = seed(t);
  const db = new DatabaseSync(petDatabasePath(directory));
  db.exec("CREATE TRIGGER fail_growth BEFORE UPDATE ON growth BEGIN SELECT RAISE(ABORT,'test'); END");
  const growth = new GrowthRepository(directory, () => start + 21 * DAY);
  assert.throws(() => growth.prepareIfReady(), /GROWTH_WRITE_FAILED/);
  assert.deepEqual(growth.read(), initialGrowth());
  db.exec('DROP TRIGGER fail_growth');
  assert.equal(growth.prepareIfReady()!.readyAtMs, start + 21 * DAY);
  db.exec("CREATE TRIGGER fail_child BEFORE UPDATE ON growth BEGIN SELECT RAISE(ABORT,'test'); END");
  assert.throws(() => growth.becomeChild(), /GROWTH_WRITE_FAILED/);
  assert.equal(growth.read()!.stage, 'baby');
  growth.close(); db.close();
});

test('v5 → newest (v6 growth, v7 child experience) keeps an exact v5 copy and every baby record, and counts days already lived (D-089)', t => {
  const { directory: seeded, start } = seed(t);
  const v5 = `${petDatabasePath(seeded)}.v5-backup`;
  assert.ok(existsSync(v5));
  // A genuine v5 store with history, as the previous build leaves it.
  const directory = workspace(t), file = petDatabasePath(directory);
  mkdirSync(path.dirname(file), { recursive: true });
  copyFileSync(v5, file);
  let db = new DatabaseSync(file);
  assert.equal(db.prepare('PRAGMA user_version').get()!.user_version, 5);
  for (let day = 0; day < 9; day++) db.prepare("INSERT INTO baby_experience(kind, at_ms) VALUES('food_offered', ?)").run(start + day * DAY + 1000);
  db.prepare("INSERT INTO baby_social_experience(kind, at_ms) VALUES('orb_play', ?)").run(start + 1000);
  const life = db.prepare('SELECT snapshot FROM baby_life').get()!.snapshot;
  const social = db.prepare('SELECT snapshot FROM baby_social').get()!.snapshot;
  db.close();
  const before = readFileSync(file);
  new BabyLifeRepository(directory, () => start).close();
  assert.deepEqual(readFileSync(`${file}.v5-backup`), before);
  db = new DatabaseSync(file, { readOnly: true });
  assert.equal(db.prepare('PRAGMA user_version').get()!.user_version, 7);
  assert.equal(db.prepare('SELECT snapshot FROM baby_life').get()!.snapshot, life);
  assert.equal(db.prepare('SELECT snapshot FROM baby_social').get()!.snapshot, social);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM baby_experience').get()!.n, 9);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM baby_social_experience').get()!.n, 1);
  assert.deepEqual(JSON.parse(String(db.prepare('SELECT snapshot FROM growth').get()!.snapshot)), initialGrowth());
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  db.close();
  // Reopening converts nothing again.
  new BabyLifeRepository(directory, () => start).close();
  assert.deepEqual(readFileSync(`${file}.v5-backup`), before);
  assert.equal(readyAt(directory, start + 14 * DAY), start + 14 * DAY);
});

test('an egg converted to v6 has no growth row until it is named, then gets it with the name', t => {
  const directory = workspace(t);
  new LifecycleRepository(directory, policy).close();
  new BabyLifeRepository(directory).close();
  let growth = new GrowthRepository(directory);
  assert.equal(growth.read(), null); assert.equal(growth.prepareIfReady(), null);
  assert.throws(() => growth.becomeChild(), /GROWTH_NOT_READY/);
  growth.close();
  hatch(directory);
  growth = new GrowthRepository(directory);
  assert.deepEqual(growth.read(), initialGrowth()); growth.close();
});

test('a growth store that disagrees with baby life is refused, not repaired', t => {
  const { directory } = seed(t);
  const db = new DatabaseSync(petDatabasePath(directory));
  db.exec('DELETE FROM growth');
  assert.throws(() => new GrowthRepository(directory), /GROWTH_STORAGE_INVALID/);
  assert.throws(() => new BabyLifeRepository(directory), /BABY_STORAGE_INVALID/);
  db.prepare('INSERT INTO growth VALUES(1, ?)').run(JSON.stringify({ ...initialGrowth(), stage: 'child' }));
  assert.throws(() => new GrowthRepository(directory), /GROWTH_STORAGE_INVALID/);
  db.close();
});

test('evening pending delivery survives reopen and only known non-delivery releases the exact reservation', t => {
  const { directory, start } = seed(t);
  const now = start + 22 * DAY;
  const first = { day: '2026-11-20', hour: 19 } as const;
  const second = { ...first, hour: 20 } as const;
  const third = { ...first, hour: 21 } as const;
  let growth = new GrowthRepository(directory, () => now);
  assert.equal(growth.reserveEveningChecklistSlot(first), false);
  growth.prepareIfReady();
  growth.becomeChild();
  const morning = { shownOn: '2026-11-20', passes: 1, restUntil: null } as const;
  growth.recordMorningGuidance(morning);
  assert.equal(growth.reserveEveningChecklistSlot(first), true);
  assert.equal(growth.read()?.eveningChecklistSlot, undefined);
  growth.close();

  growth = new GrowthRepository(directory, () => now);
  const concurrent = new GrowthRepository(directory, () => now);
  try {
    assert.equal(growth.reserveEveningChecklistSlot(first), false);
    assert.deepEqual(growth.read()?.eveningChecklistPending, first);
    assert.deepEqual(growth.read()?.morningGuidance, morning);
    growth.setProposals(false);
    assert.equal(concurrent.reserveEveningChecklistSlot(second), false);
    growth.setProposals(true);
    assert.equal(concurrent.reserveEveningChecklistSlot(second), true);
    assert.deepEqual(growth.settleEveningChecklistSlot(first, 'painted').eveningChecklistPending, second);
    const released = concurrent.settleEveningChecklistSlot(second, 'not-sent');
    assert.equal(released.eveningChecklistPending, undefined);
    assert.deepEqual(released.eveningChecklistSlot, first, 'an older ambiguous attempt is still suppressed');
    assert.equal(growth.reserveEveningChecklistSlot(first), false);
    assert.equal(growth.reserveEveningChecklistSlot(second), true);
    const saved = growth.settleEveningChecklistSlot(second, 'painted');
    assert.deepEqual(saved.eveningChecklistSlot, second);
    assert.equal(saved.eveningChecklistPending, undefined);
    assert.equal(concurrent.reserveEveningChecklistSlot(second), false);
    assert.equal(concurrent.reserveEveningChecklistSlot(third), true);
    assert.throws(() => growth.reserveEveningChecklistSlot({ ...first, day: '2027-02-30' }), /GROWTH_WRITE_FAILED/);
    assert.deepEqual(growth.read()?.eveningChecklistPending, third);
    assert.deepEqual(growth.read()?.eveningChecklistSlot, second);
    assert.deepEqual(growth.read()?.morningGuidance, morning);
  } finally { concurrent.close(); growth.close(); }
});

test('adult readiness is 14 real days after child, with one invite and a durable explicit transition', t => {
  const { directory, start } = seed(t);
  let now = start + 22 * DAY;
  let store = new GrowthRepository(directory, () => now);
  const pet = loadOrCreateEgg(directory);
  const baby = new BabyLifeRepository(directory);
  const before = baby.read();
  baby.close();
  store.prepareIfReady();
  for (const scene of ['curl', 'glow', 'settled', 'met', 'introduced'] as const) store.witness(scene);
  const childAt = store.read()!.childSinceMs!;
  store.setProposals(false);
  store.changeQueryPhrases(() => [{ phrase: '브리핑', target: '오늘 일정' }]);
  store.recordMorningGuidance({ shownOn: '2026-11-22', passes: 0, restUntil: null });
  now = childAt + 14 * DAY - 1;
  assert.equal(store.inviteAdult(), false);
  assert.throws(() => store.becomeAdult(), /GROWTH_NOT_READY/);
  store.close();
  now++;
  store = new GrowthRepository(directory, () => now);
  assert.equal(store.inviteAdult(), true);
  assert.equal(store.read()?.stage, 'child');
  store.close();
  store = new GrowthRepository(directory, () => now);
  assert.equal(store.inviteAdult(), false, 'a deferred invitation cannot replay after restart');
  const grown = store.becomeAdult();
  assert.equal(grown.stage, 'adult');
  assert.equal(grown.childSinceMs, childAt);
  assert.equal(grown.adultSinceMs, now);
  assert.deepEqual(store.becomeAdult(), grown);
  assert.deepEqual(grown.proposals, { on: false, since: childAt });
  assert.equal(grown.scene, 'introduced');
  assert.equal(new QueryPhraseService(store, () => true, () => now).resolve('브리핑'), '오늘 일정');
  assert.equal(store.read()?.morningGuidance?.shownOn, '2026-11-22');
  store.recordAsk({ kind: 'play', outcome: 'answered', atMs: now });
  assert.equal(store.askHistory(now).length, 1);
  const today = localDay(now);
  assert.equal(store.reservePreparationOffer(today), false, 'the suggestions switch applies');
  store.setProposals(true);
  assert.equal(store.reservePreparationOffer(today), true);
  store.close();
  store = new GrowthRepository(directory, () => now);
  assert.equal(store.reservePreparationOffer(today), false, 'automatic preparation remains reserved after restart');
  assert.equal(store.reservePreparationOffer(localDay(now - DAY)), false, 'clock rollback cannot repeat the card');
  store.close();
  const reopenedBaby = new BabyLifeRepository(directory);
  assert.deepEqual(reopenedBaby.read(), before);
  reopenedBaby.close();
  assert.deepEqual(loadOrCreateEgg(directory), pet);
  const copy = createSnapshot(directory, 'quit', now, 'adult-compatibility');
  const snap = new GrowthRepository(path.join(snapshotDirectory(directory), copy));
  assert.equal(snap.read()?.stage, 'adult');
  snap.close();
});
