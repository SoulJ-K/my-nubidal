import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { memoCandidate, memoMatches, parseMemoRequest } from '../src/assistant/memo-request';
import { MemoService } from '../src/assistant/memos';
import { MemoRepository, memoDatabasePath } from '../src/storage/memo-repository';
import { MEMO_MAX_COUNT, validateMemo } from '../src/shared/memo';

function workspace(t: test.TestContext) {
  const dir = mkdtempSync(path.join(tmpdir(), 'jarvis-memos-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function service(t: test.TestContext, dir = workspace(t), stage = { child: true }) {
  let now = new Date(2026, 9, 28, 10).getTime();
  const reports: string[] = [];
  const memos = new MemoService(dir, () => now, () => stage.child, code => reports.push(code));
  t.after(() => memos.dispose());
  return { dir, memos, reports, stage, advance(ms: number) { now += ms; },
    save(text: string) {
      const reply = memos.ask(`${text} 기억해 줘`);
      assert.equal(reply?.kind, 'confirm', text); if (reply?.kind !== 'confirm') throw new Error('unreachable');
      assert.equal(memos.confirm(reply.token).ok, true);
      return reply.text;
    } };
}

test('reader: 「기억해 줘」 keeps the words before it; list and recall questions are recognised (D-091 ②)', () => {
  for (const [input, text] of [['주차 B2 기억해 줘', '주차 B2'], ['주차 B2 기억해줘', '주차 B2'], ['주차 B2 꼭 기억해', '주차 B2'],
    ['자전거 열쇠는 신발장 위 기억해 둬', '자전거 열쇠는 신발장 위'], ['약속 장소를 기억해 주세요.', '약속 장소'], ['우산 회사에 둠 메모해 줘', '우산 회사에 둠'],
    ['와이파이 이름 JarvisNet 기억해 줄래?', '와이파이 이름 JarvisNet']] as const)
    assert.deepEqual(parseMemoRequest(input), { kind: 'save', text }, input);
  for (const input of ['기억한 것 보여 줘', '기억한 거 보여줘', '기억한 것들 다 보여 줘', '메모 보여 줘', '기억 목록', '뭐 기억하고 있어?', '기억하고 있는 거 보여 줘'])
    assert.deepEqual(parseMemoRequest(input), { kind: 'list' }, input);
  assert.deepEqual(parseMemoRequest('주차 어디였지?'), { kind: 'find', words: ['주차'] });
  assert.deepEqual(parseMemoRequest('자전거 어디 뒀지'), { kind: 'find', words: ['자전거'] });
  assert.deepEqual(parseMemoRequest('주차는 어디였더라'), { kind: 'find', words: ['주차'] });
  assert.deepEqual(parseMemoRequest('주차 기억해?'), { kind: 'find', words: ['주차'] });
  assert.deepEqual(parseMemoRequest('기억해 줘'), { kind: 'empty' });
  assert.deepEqual(parseMemoRequest('이거 기억해 줘'), { kind: 'empty' });
  assert.deepEqual(parseMemoRequest('이것 좀 기억해 줘'), { kind: 'empty' });
  // Widened inputs (2026-10-28): a question to the pet itself is not a memo search.
  for (const input of ['너 나 기억해?', '내가 뭐라고 했더라', '어제 뭐 먹었지?']) assert.equal(parseMemoRequest(input), null, input);
  assert.deepEqual(parseMemoRequest(`${'가'.repeat(201)} 기억해 줘`), { kind: 'too-long' });
  // Not memo sentences: these keep going to the other readers.
  for (const input of ['뭐해', '간식 먹어', '라면 3분 타이머', '오늘 뭐 있어?', '회의 알람 취소해', '기억해?', '어디였지?', '주차', '', 3, null, 'x'.repeat(501)])
    assert.equal(parseMemoRequest(input), null, String(input));
});

test('only sentences no other reader takes reach the board: a date or time stays a schedule, 타이머·간식·아기 말·제안 스위치 keep theirs', () => {
  for (const text of ['주차 B2 기억해 줘', '주차 어디였지?', '기억한 것 보여 줘', '사물함 21번 기억해 줘'])
    assert.equal(memoCandidate(text), true, text);
  for (const text of ['내일 3시 회의 기억해 줘', '20일 병원 기억해 줘', '오늘 주차 B2 기억해 줘', '10분 뒤 주차 기억해 줘', '라면 3분 타이머 기억해 줘',
    '간식 뭐였지?', '뭐해', '제안 그만', '회의 알람 기억해 줘'])
    assert.equal(memoCandidate(text), false, text);
});

test('reader: passwords, card and account numbers, 주민번호 and their shapes are never kept, asked or not', () => {
  for (const input of ['와이파이 비밀번호 1234 기억해 줘', '은행 비번 기억해 줘', '회사 패스워드 abc 기억해 줘', 'gmail password 기억해', '카드번호 기억해 줘',
    '월급 계좌 기억해 줘', '주민번호 기억해 줘', '주민등록번호 기억해 줘', 'OTP 123456 기억해 줘', '인증번호 기억해 줘', '현관 암호 기억해 줘',
    '900101-1234567 기억해 줘', '1234 5678 9012 3456 기억해 줘', '1234-5678-9012-3456 기억해 줘', '와이파이 비번 뭐였지?', '계좌 어디였지',
    '카드 뒷자리 1234 기억해 줘', '체크카드 유효기간 12/28 기억해 줘', '4321 카드 기억해 줘', 'pwd 기억해', '통장번호 기억해 줘'])
    assert.deepEqual(parseMemoRequest(input), { kind: 'sensitive' }, input);
  assert.deepEqual(parseMemoRequest('사물함 21번 기억해 줘'), { kind: 'save', text: '사물함 21번' });
  assert.deepEqual(parseMemoRequest('카드 지갑은 서랍 기억해 줘'), { kind: 'save', text: '카드 지갑은 서랍' }, 'the word alone, without digits, is kept');
});

test('matching: words overlap in either direction, particles do not matter, single letters only as whole words', () => {
  assert.equal(memoMatches(['주차'], '주차 B2'), true);
  assert.equal(memoMatches(['주차장'], '주차는 B2 기둥 옆'), true);
  assert.equal(memoMatches(['주차'], '지하 주차장 B2'), true);
  assert.equal(memoMatches(['b2'], '주차 B2'), true);
  assert.equal(memoMatches(['자전거'], '주차 B2'), false);
  assert.equal(memoMatches(['차'], '주차 B2'), false, 'one letter inside another word is not an overlap');
  assert.equal(memoMatches(['차'], '차 열쇠 서랍'), true);
});

test('repository: no file until the first memo; created owner-only; survives reopening; refuses foreign or broken files', t => {
  const dir = workspace(t);
  assert.equal(MemoRepository.open(dir), null);
  assert.equal(existsSync(memoDatabasePath(dir)), false);
  const created = MemoRepository.open(dir, { create: true })!;
  created.insert({ id: 'a', text: '주차 B2', createdAt: 1 }); created.insert({ id: 'b', text: '우산 회사', createdAt: 2 });
  created.close();
  assert.equal(statSync(memoDatabasePath(dir)).mode & 0o777, 0o600);
  const reopened = MemoRepository.open(dir)!;
  assert.deepEqual(reopened.all().map(row => row.text), ['우산 회사', '주차 B2']);
  assert.equal(reopened.remove('a'), true); assert.equal(reopened.remove('a'), false);
  reopened.close();
  // secure_delete: the removed words are not left in the file.
  assert.equal(readFileSync(memoDatabasePath(dir)).includes(Buffer.from('주차 B2')), false);
  assert.throws(() => validateMemo({ id: 'x', text: ' 앞뒤 공백 ', createdAt: 1 }), /MEMO_STORAGE_INVALID/);
  assert.throws(() => validateMemo({ id: 'x', text: '가'.repeat(201), createdAt: 1 }), /MEMO_STORAGE_INVALID/);
  for (const damage of ['empty', 'foreign', 'future', 'bad-row', 'link'] as const) {
    const other = workspace(t); mkdirSync(path.join(other, 'assistant'));
    const file = memoDatabasePath(other);
    if (damage === 'empty') writeFileSync(file, '');
    else if (damage === 'link') { writeFileSync(path.join(other, 'elsewhere'), ''); symlinkSync(path.join(other, 'elsewhere'), file); }
    else {
      MemoRepository.open(other, { create: true })!.close();
      const db = new DatabaseSync(file);
      try { db.exec(damage === 'foreign' ? 'PRAGMA application_id=0' : damage === 'future' ? 'PRAGMA user_version=2' : "INSERT INTO memos VALUES ('bad', '', 1)"); } finally { db.close(); }
    }
    const before = readFileSync(file);
    assert.throws(() => MemoRepository.open(other), /MEMO_STORAGE_INVALID/, damage);
    assert.deepEqual(readFileSync(file), before, `${damage}: left as it was`);
  }
});

test('service: the baby is not asked; the child confirms before storing, finds recent overlaps (5 at most), lists and deletes', t => {
  const f = service(t);
  f.stage.child = false;
  assert.equal(f.memos.ask('주차 B2 기억해 줘'), null, 'before the child stage the input stays as it was');
  f.stage.child = true;
  const card = f.memos.ask('주차 B2 기억해 줘');
  assert.equal(card?.kind, 'confirm'); if (card?.kind !== 'confirm') return;
  assert.equal(existsSync(memoDatabasePath(f.dir)), false, 'nothing is stored before the card is confirmed');
  f.memos.discard();
  assert.equal(f.memos.confirm(card.token).ok, false, 'a discarded card cannot be confirmed');
  f.save('주차 B2');
  assert.equal(f.memos.ask('주차 B2 기억해 줘')?.kind, 'message', 'the same words are not kept twice');
  for (let i = 1; i <= 6; i++) { f.advance(60_000); f.save(`주차권 ${i}번 칸`); }
  f.advance(60_000); f.save('우산은 회사 사물함');
  const found = f.memos.ask('주차 어디였지?');
  assert.equal(found?.kind, 'items'); if (found?.kind !== 'items') return;
  assert.deepEqual(found.items.map(item => item.text), ['주차권 6번 칸', '주차권 5번 칸', '주차권 4번 칸', '주차권 3번 칸', '주차권 2번 칸']);
  assert.equal(found.deletable, false); assert.equal(found.items[0].when, '10월 28일');
  const none = f.memos.ask('자전거 어디 뒀지?');
  assert.equal(none?.kind, 'message'); assert.match(none?.kind === 'message' ? none.message : '', /겹치는 말이 있는 게 없어요/);
  const all = f.memos.ask('기억한 것 보여 줘');
  assert.equal(all?.kind === 'items' && all.items.length, 8); assert.equal(all?.kind === 'items' && all.deletable, true);
  const id = all?.kind === 'items' ? all.items.find(item => item.text === '우산은 회사 사물함')!.id : '';
  const after = f.memos.remove(id);
  assert.equal(after.kind === 'items' && after.items.length, 7);
  assert.equal(f.memos.remove(id).kind, 'message', 'already gone');
  assert.deepEqual(f.reports, [], 'no failure, nothing reported');
});

test('service: memos survive a restart; sensitive words, empties and a full board are refused without storing', t => {
  const f = service(t);
  f.save('주차 B2');
  f.memos.dispose();
  const again = new MemoService(f.dir, () => Date.now(), () => true);
  t.after(() => again.dispose());
  const found = again.ask('주차 어디였지');
  assert.equal(found?.kind === 'items' && found.items[0].text, '주차 B2');
  for (const input of ['와이파이 비밀번호 1234 기억해 줘', '카드번호 1234-5678-9012-3456 기억해 줘', '기억해 줘']) {
    const reply = again.ask(input);
    assert.equal(reply?.kind, 'message', input);
  }
  assert.match((again.ask('은행 비번 기억해 줘') as { message: string }).message, /^비밀번호 같은 내용은 기억하지 않아요/);
  const full = workspace(t);
  const repository = MemoRepository.open(full, { create: true })!;
  for (let i = 0; i < MEMO_MAX_COUNT; i++) repository.insert({ id: `m${i}`, text: `합성 메모 ${i}`, createdAt: i });
  repository.close();
  const crowded = new MemoService(full, () => Date.now(), () => true);
  t.after(() => crowded.dispose());
  assert.match((crowded.ask('주차 B2 기억해 줘') as { message: string }).message, /500개까지/);
});

test('service: a broken board is reported by code only and left untouched; the words never reach the report', t => {
  const f = service(t);
  mkdirSync(path.join(f.dir, 'assistant'), { recursive: true });
  writeFileSync(memoDatabasePath(f.dir), 'synthetic damaged 주차 B2');
  const reply = f.memos.ask('주차 어디였지?');
  assert.equal(reply?.kind, 'message'); assert.match(reply?.kind === 'message' ? reply.message : '', /읽지 못했어요/);
  assert.deepEqual(f.reports, ['memo_storage_failed']);
  assert.equal(readFileSync(memoDatabasePath(f.dir), 'utf8'), 'synthetic damaged 주차 B2');
  assert.ok(f.reports.every(code => /^[a-z_]+$/.test(code)));
});
