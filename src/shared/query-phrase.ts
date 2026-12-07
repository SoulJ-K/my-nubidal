export const QUERY_TARGETS = ['오늘 일정', '이번 주 일정', '남은 할 일'] as const;
export type QueryTarget = typeof QUERY_TARGETS[number];
export const QUERY_PHRASE_LIMIT = 20;
export const QUERY_PHRASE_LENGTH = 48;

export interface QueryPhrase {
  readonly phrase: string;
  readonly target: QueryTarget;
}

export function normalizeQueryPhrase(input: unknown): string | null {
  if (typeof input !== 'string' || input.length > 500 || /[\p{Cc}\p{Cf}]/u.test(input)) return null;
  const phrase = input.normalize('NFKC').trim().replace(/[?!.~。]+$/u, '').trim().replace(/\s+/gu, ' ');
  return phrase.length <= QUERY_PHRASE_LENGTH && /^[\p{L}\p{N} ]+$/u.test(phrase) && /\p{L}/u.test(phrase)
    ? phrase : null;
}

export const queryPhraseKey = (phrase: string) => phrase.toLowerCase();

export function isQueryTarget(value: unknown): value is QueryTarget {
  return QUERY_TARGETS.some(target => target === value);
}

export function validQueryPhrases(value: unknown): value is readonly QueryPhrase[] {
  if (!Array.isArray(value) || value.length > QUERY_PHRASE_LIMIT) return false;
  const keys = new Set<string>();
  for (const row of value) {
    if (!row || typeof row.phrase !== 'string' || normalizeQueryPhrase(row.phrase) !== row.phrase || !isQueryTarget(row.target)) return false;
    const key = queryPhraseKey(row.phrase);
    if (keys.has(key)) return false;
    keys.add(key);
  }
  return true;
}

export type QueryPhraseReply =
  | { kind: 'list'; items: readonly QueryPhrase[]; message?: string }
  | { kind: 'confirm'; item: QueryPhrase; token: string }
  | { kind: 'error'; message: string };

export interface QueryPhrasePanelAPI {
  list(): Promise<QueryPhraseReply>;
  preview(phrase: string, target: string): Promise<QueryPhraseReply>;
  teach(text: string): Promise<QueryPhraseReply | null>;
  confirm(token: string): Promise<QueryPhraseReply>;
  remove(phrase: string, target: QueryTarget): Promise<QueryPhraseReply>;
  discard(): Promise<void>;
}
