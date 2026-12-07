import assert from 'node:assert/strict';
import test from 'node:test';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { askAllowedToday, askChances, askWeights, chooseAsk, CHILD_ASK, innateAsk, type AskEvidence, type AskRecord } from '../src/pet/child-ask';
import { hatchScenes } from '../src/pet/lifecycle';
import { BabyLifeRepository } from '../src/storage/baby-life-repository';
import { GrowthRepository } from '../src/storage/growth-repository';
import { LifecycleRepository } from '../src/storage/lifecycle-repository';
import { petDatabasePath } from '../src/storage/pet-repository';

const MIN = 60_000, DAY = 24 * 60 * MIN;
const NOON = new Date(2026, 9, 20, 12).getTime();
const none: AskEvidence = { touch: [], touchSocial: [], repeatedTouch: [], play: [], food: [] };
function seed(t: test.TestContext) {
  t.mock.method(Date, 'now', () => NOON);
  const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-child-ask-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const lifecycle = new LifecycleRepository(directory, { namePolicy: { trim: true, maxCodePoints: 20 }, developmentTrigger: true });
  let s = lifecycle.apply(0, { type: 'prepare' });
  for (const scene of hatchScenes) s = lifecycle.apply(s.revision, { type: 'witness', scene });
  lifecycle.apply(s.revision, { type: 'name', name: '별' }); lifecycle.close();
  const baby = new BabyLifeRepository(directory); const start = baby.read()!.observedAtMs; baby.close();
  return { directory, start };
}
const child = (directory: string, start: number) => {
  const growth = new GrowthRepository(directory, () => start + 21 * DAY);
  growth.prepareIfReady(); growth.becomeChild(); return growth;
};

test('three a day, an hour apart, and none after two in a row went by today', () => {
  const at = (minutes: number, outcome: AskRecord['outcome'] = 'answered'): AskRecord => ({ atMs: NOON + minutes * MIN, kind: 'touch', outcome });
  assert.equal(askAllowedToday([], NOON), true);
  assert.equal(askAllowedToday([at(-59)], NOON), false, 'less than an hour since the last');
  assert.equal(askAllowedToday([at(-60)], NOON), true);
  assert.equal(askAllowedToday([at(-300), at(-200), at(-100)], NOON), false, 'three today');
  assert.equal(askAllowedToday([at(-300, 'passed'), at(-200, 'passed')], NOON), false, 'two unanswered in a row');
  assert.equal(askAllowedToday([at(-300, 'passed'), at(-200, 'answered')], NOON), true);
  assert.equal(askAllowedToday([at(-14 * 60, 'passed'), at(-13 * 60, 'passed')], NOON), true, 'yesterday\'s run does not stop today');
  assert.equal(CHILD_ASK.durationMs, 8000);
});

test('the lean follows the days of care, newer days more; the total never grows with care', () => {
  const daysAgo = (n: number) => NOON - n * DAY;
  const food = askWeights({ ...none, food: [daysAgo(0), daysAgo(0) + MIN, daysAgo(1), daysAgo(2)] }, NOON, 'play');
  assert.ok(food.food > food.touch && food.food > food.play - 0.5, 'food days lean toward food');
  assert.ok(Math.abs(food.food - (0.5 + 1 + (1 - 1 / 28) + (1 - 2 / 28))) < 1e-9, 'one weight per day, decaying with age');
  assert.equal(askWeights({ ...none, food: [daysAgo(28), daysAgo(40)] }, NOON, 'play').food, 0.5, 'older than 28 days does not count');
  const uncomfortable = askWeights({ ...none, touch: [daysAgo(1)], repeatedTouch: [daysAgo(1) + MIN] }, NOON, 'play');
  assert.equal(uncomfortable.touch, 0.5, 'clicks on a day of repeated touching do not count');
  const praise = askWeights({ ...none, touch: [daysAgo(1)], touchSocial: [daysAgo(1) + MIN], repeatedTouch: [daysAgo(1) + 2 * MIN] }, NOON, 'play');
  assert.ok(praise.touch > 0.5, 'praise on that day still counts');
  // Chances over what is possible now; never below 15%, and they always add up to one.
  const chances = askChances({ touch: 30, play: 0.5, food: 0.5 }, ['touch', 'play', 'food']);
  assert.ok(chances.play! >= CHILD_ASK.floor && chances.food! >= CHILD_ASK.floor);
  assert.ok(Math.abs(Object.values(chances).reduce((a, b) => a + b!, 0) - 1) < 1e-9);
  assert.deepEqual(Object.keys(askChances({ touch: 1, play: 1, food: 1 }, ['touch', 'play'])), ['touch', 'play'], 'food only when it is out');
  assert.equal(chooseAsk({ touch: 1, play: 1, food: 1 }, ['touch', 'play'], 0), 'touch');
  assert.equal(chooseAsk({ touch: 1, play: 1, food: 1 }, ['touch', 'play'], 0.999), 'play');
  assert.equal(chooseAsk({ touch: 1, play: 1, food: 1 }, [], 0.5), null);
  // Inborn lean: stable for one orb, and different orbs differ.
  assert.equal(innateAsk('pet-a:orb'), innateAsk('pet-a:orb'));
  assert.ok(new Set(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map(id => innateAsk(`${id}:orb`))).size > 1);
});

test('v6 → v7 keeps an exact v6 copy; a requested 구슬놀이 is kept apart from solo play; asks are a child\'s', t => {
  const { directory, start } = seed(t);
  const file = petDatabasePath(directory);
  assert.ok(existsSync(`${file}.v6-backup`));
  // A genuine v6 store, as the previous build leaves it, converts again with an exact copy.
  const other = mkdtempSync(path.join(tmpdir(), 'jarvis-child-ask-v6-')); t.after(() => rmSync(other, { recursive: true, force: true }));
  mkdirSync(path.join(other, 'pet')); copyFileSync(`${file}.v6-backup`, petDatabasePath(other));
  const v6 = readFileSync(petDatabasePath(other));
  new BabyLifeRepository(other, () => start).close();
  assert.deepEqual(readFileSync(`${petDatabasePath(other)}.v6-backup`), v6);
  const db = new DatabaseSync(petDatabasePath(other), { readOnly: true });
  assert.equal(db.prepare('PRAGMA user_version').get()!.user_version, 7);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM child_experience').get()!.n, 0);
  db.close();

  let now = start;
  const baby = new BabyLifeRepository(directory, () => now);
  now = start + 6000; baby.apply({ type: 'orb' });              // requested and started
  now = start + 12_000; baby.apply({ type: 'orb' });            // within its own five-minute gap: no new game
  now = start + 5 * MIN + 13_000; baby.apply({ type: 'tick', active: true, cursorNear: false }); // solo play
  baby.close();
  const check = new DatabaseSync(file, { readOnly: true });
  assert.deepEqual(check.prepare("SELECT kind FROM child_experience").all().map(r => r.kind), ['requested_orb_play']);
  assert.ok(Number(check.prepare("SELECT COUNT(*) AS n FROM baby_social_experience WHERE kind='orb_play'").get()!.n) >= 2, 'both games are still orb_play there');
  check.close();

  const babyGrowth = new GrowthRepository(directory, () => start);
  assert.throws(() => babyGrowth.recordAsk({ kind: 'touch', outcome: 'answered', atMs: start }), /GROWTH_NOT_CHILD/);
  babyGrowth.close();
  const growth = child(directory, start);
  growth.recordAsk({ kind: 'play', outcome: 'passed', atMs: start + 22 * DAY });
  growth.recordAsk({ kind: 'touch', outcome: 'answered', atMs: start + 22 * DAY + 2 * 60 * MIN });
  assert.throws(() => growth.recordAsk({ kind: 'nap' as never, outcome: 'answered', atMs: start }), /INVALID_ASK/);
  assert.deepEqual(growth.askHistory(start + 22 * DAY).map(r => [r.kind, r.outcome]), [['play', 'passed'], ['touch', 'answered']]);
  // The requested game counts as play care; repeated asks do not become care themselves.
  assert.deepEqual(growth.askEvidence(start + 1000 + 27 * DAY).play, [start + 6000]);
  assert.deepEqual(growth.askEvidence(start + 29 * DAY).play, [], 'outside the 28-day window');
  growth.close();
});
