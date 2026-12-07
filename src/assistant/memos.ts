import { randomUUID } from 'node:crypto';
import { MEMO_MAX_COUNT, type MemoRecord, type MemoReply } from '../shared/memo';
import { MemoRepository } from '../storage/memo-repository';
import { memoMatches, parseMemoRequest } from './memo-request';

const FIND_LIMIT = 5;
const SENSITIVE = '비밀번호 같은 내용은 기억하지 않아요. 카드·계좌·주민번호·인증번호도 마찬가지예요. 그런 정보는 비밀번호 관리 앱에 두세요.';
const READ_FAILED = '기억한 것을 읽지 못했어요. 저장된 내용은 그대로 두었어요.';

/**
 * The child's 「기억해 줘」 board (D-091 ②). Nothing is stored before the user confirms the card, and the board's
 * file is made on the first confirmed memo. The baby gets null (its input stays as it was). Memo words never reach
 * a log: failures are reported by code only.
 */
export class MemoService {
  private repository?: MemoRepository | null;
  private draft?: { token: string; text: string; practiceId?: string };
  constructor(private directory: string, private now: () => number, private child: () => boolean,
    private report: (code: string) => void = () => {}) {}
  /** null when this is not a memo sentence, or before the child stage. */
  ask(input: unknown, practice?: { kind: 'save' | 'find'; id: string }): MemoReply | null {
    this.discard();
    if (!this.child()) return null;
    const request = parseMemoRequest(input);
    if (!request) return null;
    if (request.kind === 'sensitive') return { kind: 'message', message: SENSITIVE };
    if (request.kind === 'empty') return { kind: 'message', message: '무엇을 기억할까요? 예: 주차 B2 기억해 줘', error: true };
    if (request.kind === 'too-long') return { kind: 'message', message: '기억할 내용은 200자 안으로 적어 주세요.', error: true };
    if (practice && request.kind !== practice.kind) return null;
    let rows: MemoRecord[];
    try { rows = this.open(false)?.all() ?? []; } catch { return this.failed(); }
    if (request.kind === 'save') {
      if (rows.some(row => row.text === request.text)) return { kind: 'message', message: practice
        ? '이미 기억한 내용이에요. 체험에서는 다른 내용을 적어 주세요.'
        : '이미 기억하고 있어요. 「기억한 것 보여 줘」로 볼 수 있어요.' };
      if (rows.length >= MEMO_MAX_COUNT) return { kind: 'message', message: `기억할 수 있는 건 ${MEMO_MAX_COUNT}개까지예요. 「기억한 것 보여 줘」에서 지운 뒤 다시 말해 주세요.`, error: true };
      this.draft = { token: randomUUID(), text: request.text, practiceId: practice?.id };
      return { kind: 'confirm', token: this.draft.token, text: request.text, message: '내용을 확인한 뒤 「기억하기」를 눌러 주세요. 아직 저장하지 않았습니다.' };
    }
    if (request.kind === 'list') {
      if (!rows.length) return { kind: 'message', message: '아직 기억한 게 없어요. 예: 주차 B2 기억해 줘' };
      return { kind: 'items', message: `기억한 것 ${rows.length}개예요. 최근 것부터 보여 드려요.`, items: rows.map(view), deletable: true };
    }
    const found = rows.filter(row => memoMatches(request.words, row.text)).slice(0, FIND_LIMIT);
    if (!found.length) return { kind: 'message', message: rows.length ? '기억한 것 중에 겹치는 말이 있는 게 없어요. 「기억한 것 보여 줘」로 전체를 볼 수 있어요.' : '아직 기억한 게 없어요. 예: 주차 B2 기억해 줘' };
    return { kind: 'items', message: found.length === 1 ? '기억한 것 중에 이게 있어요.' : `기억한 것 중에 겹치는 게 ${found.length}개 있어요. 최근 것부터예요.`, items: found.map(view), deletable: false };
  }
  /** Stores the confirmed card; the board's file is made here the first time. */
  confirm(token: unknown): { ok: boolean; message: string } {
    const draft = this.draft;
    if (!this.child() || !draft || draft.token !== token) return { ok: false, message: '먼저 기억할 내용을 확인해 주세요.' };
    try {
      const repository = this.open(true)!;
      const existing = repository.all().find(row => row.text === draft.text);
      if (draft.practiceId && existing && existing.id !== draft.practiceId)
        return { ok: false, message: '이미 기억한 내용이에요. 체험에서는 다른 내용을 적어 주세요.' };
      if (!existing)
        repository.insert({ id: draft.practiceId ?? randomUUID(), text: draft.text, createdAt: Math.trunc(this.now()) });
    } catch { this.report('memo_write_failed'); return { ok: false, message: '기억하지 못했어요. 잠시 뒤 다시 확인해 주세요.' }; }
    this.discard();
    return { ok: true, message: '기억했어요. 「주차 어디였지?」처럼 물어보거나 「기억한 것 보여 줘」로 볼 수 있어요.' };
  }
  /** Deletes one memo after the window's own confirmation, then shows what is left. */
  remove(id: unknown): MemoReply {
    if (!this.child()) return { kind: 'message', message: '지금은 지울 수 없어요.', error: true };
    let rows: MemoRecord[];
    try {
      const repository = this.open(false);
      if (typeof id !== 'string' || !repository?.remove(id)) return { kind: 'message', message: '이미 지웠거나 없는 메모예요.', error: true };
      rows = repository.all();
    } catch { this.report('memo_write_failed'); return { kind: 'message', message: '지우지 못했어요. 목록은 그대로예요.', error: true }; }
    if (!rows.length) return { kind: 'message', message: '지웠어요. 이제 기억한 게 없어요.' };
    return { kind: 'items', message: `지웠어요. 남은 것 ${rows.length}개예요.`, items: rows.map(view), deletable: true };
  }
  text(id: string): string | undefined { return this.open(false)?.text(id); }
  discard(): void { this.draft = undefined; }
  dispose(): void { this.discard(); try { this.repository?.close(); } catch { /* Closing never reports contents. */ } this.repository = undefined; }
  private open(create: boolean): MemoRepository | null {
    if (this.repository) return this.repository;
    try {
      const opened = MemoRepository.open(this.directory, { create });
      if (opened) this.repository = opened;
      return opened;
    } catch (error) { this.report('memo_storage_failed'); throw error; }
  }
  private failed(): MemoReply { return { kind: 'message', message: READ_FAILED, error: true }; }
}

const view = (row: MemoRecord) => {
  const date = new Date(row.createdAt);
  return { id: row.id, text: row.text, when: `${date.getMonth() + 1}월 ${date.getDate()}일` };
};
