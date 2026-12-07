import { TaskRepository } from '../src/storage/task-repository';
import assert from 'node:assert/strict';
import test from 'node:test';
import { cpSync, mkdtempSync, readdirSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { CALENDAR_STORE_FILE, STORE_FORMATS, upgradeCopyFormat } from '../src/storage/store-formats';
import { SNAPSHOT_STORES } from '../src/storage/snapshots';
import { loadOrCreateEgg } from '../src/storage/pet-repository';
import { LifecycleRepository } from '../src/storage/lifecycle-repository';
import { BabyLifeRepository } from '../src/storage/baby-life-repository';
import { TimerRepository } from '../src/storage/timer-repository';
import { ScheduleRepository } from '../src/storage/schedule-repository';
import { FollowupRepository } from '../src/storage/followup-repository';
import { MemoRepository, memoDatabasePath } from '../src/storage/memo-repository';
import { AppleCalendarRepository } from '../src/storage/apple-calendar-repository';

// Format cross-check for CI (2026-10-23 audit, docs I11): the shared list in store-formats.ts must match what each
// repository actually writes and still converts, and the copy names it leaves. Pure Node: no Electron, no hidden app.
// tests/manual-backup.test.mjs repeats this against the backup tool itself (run separately with scripts/test-manual-backup.mjs);
// tests/snapshots.test.ts only checks that the snapshot module reads this same list.
type StoreFile = (typeof STORE_FORMATS)[number][0];
/** Open one store exactly as app startup does (src/main/app.ts order for the pet chain). */
const openers: Record<StoreFile, (dir: string) => void> = {
  'pet/pet.sqlite3': dir => { loadOrCreateEgg(dir); new LifecycleRepository(dir, { namePolicy: { trim: true, maxCodePoints: 20 } }).close(); new BabyLifeRepository(dir).close(); },
  'assistant/timers.sqlite3': dir => new TimerRepository(dir).close(),
  'assistant/schedules.sqlite3': dir => new ScheduleRepository(dir).close(),
  'assistant/followups.sqlite3': dir => new FollowupRepository(dir).close(),
  // Optional: the app opens an existing board, and makes one only for the first confirmed memo.
  'assistant/tasks.sqlite3': dir => { TaskRepository.open(dir, {create:true})!.close(); },
  'assistant/memos.sqlite3': dir => { MemoRepository.open(dir, { create: true })!.close(); },
  [CALENDAR_STORE_FILE]: dir => {
    const calendar = new AppleCalendarRepository(dir);
    try { calendar.wasSaved('synthetic'); } finally { calendar.close(); }
  },
};
const range = (from: number, to: number) => Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);
const extraFiles = (dir: string) => (['pet', 'assistant'] as const)
  .flatMap(folder => readdirSync(path.join(dir, folder)).map(name => `${folder}/${name}`))
  .filter(relative => !STORE_FORMATS.some(([file]) => file === relative));
function pragma(file: string, name: 'user_version' | 'application_id') {
  const db = new DatabaseSync(file, { readOnly: true });
  try { return db.prepare(`PRAGMA ${name}`).get()?.[name]; } finally { db.close(); }
}
function setFormat(file: string, version: number) {
  const db = new DatabaseSync(file);
  try { db.exec(`PRAGMA user_version=${version}`); } finally { db.close(); }
}
function workspace(t: test.TestContext) {
  const dir = mkdtempSync(path.join(tmpdir(), 'jarvis-store-formats-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
/** A fresh profile opened by every repository: newest formats, plus the copies the pet chain keeps while converting. */
function freshProfile(t: test.TestContext) {
  const dir = workspace(t);
  for (const [file] of STORE_FORMATS) openers[file](dir);
  return dir;
}
/** Copy only the four stores (no kept copies) into a new folder. */
function storesOnly(from: string, t: test.TestContext) {
  const dir = path.join(workspace(t), 'profile');
  for (const folder of ['pet', 'assistant']) cpSync(path.join(from, folder), path.join(dir, folder), { recursive: true });
  for (const relative of extraFiles(dir)) unlinkSync(path.join(dir, relative));
  return dir;
}

test('the list names every store once, and the snapshot module reads the same list', () => {
  assert.equal(SNAPSHOT_STORES, STORE_FORMATS);
  assert.equal(new Set(STORE_FORMATS.map(([file]) => file)).size, STORE_FORMATS.length);
  for (const [file, id, newest, oldest, naming, presence] of STORE_FORMATS) {
    if (file === CALENDAR_STORE_FILE) {
      assert.deepEqual([id, oldest, newest], [0, 0, 0]);
    } else {
      assert.ok(Number.isInteger(id) && id > 0, file);
      assert.ok(Number.isInteger(oldest) && oldest >= 1 && Number.isInteger(newest) && newest >= oldest, `${file}: oldest ${oldest} ≤ newest ${newest}`);
    }
    assert.ok(['plain', 'stamped'].includes(naming), file);
    assert.ok(['required', 'optional'].includes(presence), file);
  }
  assert.equal(new Set(STORE_FORMATS.map(([, id]) => id)).size, STORE_FORMATS.length, 'application ids are distinct');
  // The pet file comes first: the snapshot copier treats it as the sign that a pet exists.
  assert.equal(STORE_FORMATS[0][5], 'required');
});

test('the optional memo board is listed as optional and is not made by opening it without a memo', t => {
  const dir = workspace(t);
  assert.deepEqual(STORE_FORMATS.filter(([, , , , , presence]) => presence === 'optional').map(([file]) => file), ['assistant/memos.sqlite3', 'assistant/tasks.sqlite3', CALENDAR_STORE_FILE]);
  assert.equal(MemoRepository.open(dir), null);
  assert.throws(() => readdirSync(path.join(dir, 'assistant')), /ENOENT/, 'not even its folder is made');
  assert.equal(memoDatabasePath(dir), path.join(dir, 'assistant/memos.sqlite3'));
});

test('fresh stores carry the newest format and application id of the list; every kept conversion copy has a listed name', t => {
  const dir = freshProfile(t);
  for (const [file, id, newest] of STORE_FORMATS) {
    assert.equal(pragma(path.join(dir, file), 'user_version'), newest, `${file}: 저장소가 실제로 쓰는 형식과 store-formats.ts의 최신 형식이 다릅니다. 목록(백업 도구·스냅샷이 함께 읽음)을 갱신하세요.`);
    assert.equal(pragma(path.join(dir, file), 'application_id'), id, `${file}: application_id가 목록과 다릅니다.`);
  }
  for (const relative of extraFiles(dir)) assert.notEqual(upgradeCopyFormat(relative), null, `${relative}: 저장소가 남긴 변환 사본 이름을 목록의 이름 규칙이 모릅니다.`);
  // A new pet passes through every pet conversion (ADR-001 keeps a copy of each format it converts from).
  const petCopies = extraFiles(dir).filter(r => r.startsWith('pet/')).map(r => upgradeCopyFormat(r)).sort((a, b) => a! - b!);
  const pet = STORE_FORMATS.find(([file]) => file === 'pet/pet.sqlite3')!;
  assert.deepEqual(petCopies, range(pet[3], pet[2] - 1));
});

test('each repository opens exactly the formats oldest..newest: a listed older format starts converting (leaving a copy of that format), others are refused without a copy', t => {
  const fresh = freshProfile(t);
  for (const [file, , newest, oldest] of STORE_FORMATS) {
    // This repository has no header-based dispatch; the backup checks its schema instead.
    if (file === CALENDAR_STORE_FILE) continue;
    const opened: number[] = [];
    for (const format of range(0, newest + 2)) {
      const dir = storesOnly(fresh, t);
      setFormat(path.join(dir, file), format);
      let ok = true;
      try { openers[file](dir); } catch { ok = false; }
      // A conversion first keeps a copy of the old format, so a format the repository starts converting leaves one
      // even when this relabelled synthetic schema then fails to convert.
      const kept = extraFiles(dir).map(relative => [relative, upgradeCopyFormat(relative)] as const);
      for (const [relative, copyFormat] of kept) assert.notEqual(copyFormat, null, `${relative}: 저장소가 남긴 변환 사본 이름이 목록의 규칙과 다릅니다.`);
      if (ok || kept.some(([, copyFormat]) => copyFormat === format)) opened.push(format);
      else assert.deepEqual(kept, [], `${file} 형식 ${format}: 거절하면서 사본을 남겼습니다.`);
    }
    assert.deepEqual(opened, range(oldest, newest), `${file}: 앱이 여는 형식과 store-formats.ts가 다릅니다. 백업 도구·스냅샷이 모르는 형식이 생겼습니다.`);
  }
});

test('copy name rule: only <file>.v<N>-backup (plain) or <file>.v<N>-backup-<ms>-<pid> (stamped) with oldest ≤ N < newest', () => {
  for (const [file, , newest, oldest, naming] of STORE_FORMATS) {
    const name = (n: number | string, style = naming) => `${file}.v${n}-backup${style === 'stamped' ? '-1700000000000-4242' : ''}`;
    for (const n of range(oldest, newest - 1)) assert.equal(upgradeCopyFormat(name(n)), n, name(n));
    for (const n of [newest, newest + 1, oldest - 1, 0]) assert.equal(upgradeCopyFormat(name(n)), null, name(n));
    assert.equal(upgradeCopyFormat(name(oldest, naming === 'plain' ? 'stamped' : 'plain')), null, `${file}: the other naming style is not this store's`);
    for (const bad of [`${file}.v0${oldest}-backup`, `${file}.v${oldest}-backup-`, `${file}.v${oldest}-backup-x-1`, `${file}-wal`, `${file}-journal`, `${file}.bak`])
      assert.equal(upgradeCopyFormat(bad), null, bad);
  }
  assert.equal(upgradeCopyFormat('assistant/other.sqlite3.v1-backup'), null);
  assert.equal(upgradeCopyFormat('pet/pet.sqlite3'), null);
});
