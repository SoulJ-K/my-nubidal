/** The child's 「기억해 줘」 board (D-091 ②). Pure data and checks, no imports: the backup tool reads this file directly. */
export interface MemoRecord {
  readonly id: string;
  /** The user's own words, kept on this Mac only until the user deletes them. Never logged. */
  readonly text: string;
  readonly createdAt: number;
}
export const MEMO_MAX_LENGTH = 200;
export const MEMO_MAX_COUNT = 500;

/** Throws MEMO_STORAGE_INVALID for anything the repository would not have written. */
export function validateMemo(value: unknown): asserts value is MemoRecord {
  const r = value as MemoRecord;
  if (!r || typeof r !== 'object' || typeof r.id !== 'string' || !/^[\w-]{1,80}$/.test(r.id) ||
      typeof r.text !== 'string' || !r.text.trim() || r.text !== r.text.trim() || [...r.text].length > MEMO_MAX_LENGTH ||
      !Number.isSafeInteger(r.createdAt) || r.createdAt < 0) throw new Error('MEMO_STORAGE_INVALID');
}

/** What the input window shows. Dates only as a short label; the renderer never sees storage ids beyond the row key. */
export type MemoReply =
  | { kind: 'confirm'; token: string; text: string; message: string }
  | { kind: 'message'; message: string; error?: boolean }
  | { kind: 'items'; message: string; items: { id: string; text: string; when: string }[]; deletable: boolean };
export interface MemoPanelAPI {
  ask(text: string): Promise<MemoReply | null>;
  confirm(token: string): Promise<{ ok: boolean; message: string }>;
  remove(id: string): Promise<MemoReply>;
  discard(): Promise<void>;
}
