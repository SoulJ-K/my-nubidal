/**
 * The child's 「기억해 줘」 board (D-091 ②): a bounded rule reader, no LLM. Pure function: no Electron, DOM or storage.
 * Only sentences no other reader takes reach it (src/main/prompt-window.ts): a date or time keeps a sentence a schedule.
 */
import { MEMO_MAX_LENGTH } from '../shared/memo';
import { routeRequest } from './request-route';
import { parseProposalToggle } from './move-proposal';
import { parseBabyInput } from '../pet/baby-social';

export type MemoRequest =
  | { kind: 'save'; text: string }
  | { kind: 'find'; words: string[] }
  | { kind: 'list' }
  /** 「기억해 줘」 with nothing to keep. */
  | { kind: 'empty' }
  /** Passwords, card or account numbers and the like are never kept (PRD 28장). */
  | { kind: 'sensitive' }
  | { kind: 'too-long' };

const sensitive = new RegExp([
  '비밀\\s*번호', '비번', '패스\\s*워드', 'password', 'passwd', 'pwd', '(?:^|[^a-z])pw(?:[^a-z]|$)', '암호',
  '카드\\s*번호', '계좌', '통장\\s*번호', '주민\\s*(?:등록\\s*)?번호', '보안\\s*카드', 'otp', 'cvc', 'cvv', '(?:pin|핀)\\s*번호', '인증\\s*번호',
  // A card with digits (뒷자리 1234, 유효기간 12/28) is treated like its number.
  '카드[^\\d]{0,12}\\d{2,}', '\\d{2,}[^\\d]{0,12}카드',
  // 주민번호 and card-number shapes, even without the words.
  '\\d{6}\\s*-\\s*[1-8]\\d{6}', '(?:\\d{4}[\\s-]?){3}\\d{4}',
].join('|'), 'i');
export const containsSensitiveText = (text: string) => sensitive.test(text.normalize('NFKC'));
/** Remember-requests end with one of these; 「기억해?」 alone is a question (find). */
const saveCue = /\s*(?:(?:꼭|좀)\s*)?(?:기억\s*해\s*(?:줘|주세요|줄래|둬|둬요|놔|놓아\s*줘|놔\s*줘|둘래|두세요|줘요)?|메모\s*해\s*(?:줘|주세요|둬|놔)?)$/;
const listCue = /^(?:(?:내가\s*)?(?:기억(?:한|해\s*둔|해둔|해\s*달라고\s*한|하고\s*있는)\s*(?:것|거|것들|거들|메모)|메모(?:한\s*(?:것|거))?|기억)(?:\s*(?:다|전부|모두))?\s*(?:보여\s*(?:줘|주세요|줄래)|알려\s*(?:줘|주세요)|목록(?:\s*보여\s*줘)?|뭐\s*있어)|뭐\s*기억하고\s*있어)$/;
/** 어디였지, 뭐였더라, 어디 뒀지, 언제였던가, 기억나? — a past-tense recall question. */
const recallCue = /(?:였|이었|었|았|했|뒀|놨|댔|넣었)(?:지|더라|던가|던가요|죠)$|기억\s*(?:나|나니|나요|해|하니|하지|하고\s*있어)\s*\??$/;
const questionWords = new Set(['어디', '어디에', '뭐', '뭘', '뭐라고', '무엇', '무슨', '언제', '몇', '누구', '어떻게', '혹시', '아까', '방금', '전에',
  '어제', '그제', '그저께', '내가', '내', '나', '너', '네가', '니가', '제', '그', '이', '저', '그거', '이거', '저거', '이것', '그것', '저것', '거', '것', '좀',
  '기억', '기억나', '기억나?', '기억해', '기억해?']);
const particle = /(?:에서는|에서|에게|한테|으로|은|는|이|가|을|를|에|도|만|의|랑|로)$/;

/** Words for overlap: particles off, question words and the recall ending dropped. */
export function memoWords(text: string): string[] {
  return text.toLowerCase().replace(/[?？!.,~]/g, ' ').split(/\s+/)
    .filter(word => word && !questionWords.has(word) && !recallCue.test(word))
    .map(word => word.length > 2 || /[a-z0-9]/.test(word) ? word.replace(particle, '') || word : word)
    .filter(word => word && !questionWords.has(word));
}

/** True when no other reader takes the sentence: 타이머, a date or time (a schedule, D-091), a snack, the baby's
 * phrases and the suggestion switch keep their own readers. The input window and the baseline runner share this. */
export function memoCandidate(text: string): boolean {
  return !/타이머/.test(text) && routeRequest(text) === 'timer' && !parseBabyInput(text) && parseProposalToggle(text) === null;
}

export function parseMemoRequest(input: unknown): MemoRequest | null {
  if (typeof input !== 'string' || !input.trim() || input.length > 500) return null;
  const text = input.trim().replace(/[.!~]+$/, '').trim();
  const asked = /[?？]$/.test(text);
  const body = text.replace(/[?？]+$/, '').trim();
  if (listCue.test(body)) return { kind: 'list' };
  // 「기억해 줄래?」 asks for keeping; a bare 「기억해?」 asks whether it is kept.
  const keep = saveCue.exec(body);
  if (keep && (!asked || /줄래$/.test(body))) {
    const kept = body.slice(0, keep.index).trim().replace(/(?:을|를)$/, '').trim();
    // 「이거 기억해 줘」 names nothing to keep.
    if (!kept || kept.split(/\s+/).every(word => questionWords.has(word))) return { kind: 'empty' };
    if (containsSensitiveText(kept)) return { kind: 'sensitive' };
    if ([...kept].length > MEMO_MAX_LENGTH) return { kind: 'too-long' };
    return { kind: 'save', text: kept };
  }
  if (!recallCue.test(body) && !(asked && keep)) return null;
  if (containsSensitiveText(body)) return { kind: 'sensitive' };
  const words = memoWords(body);
  return words.length ? { kind: 'find', words } : null;
}

/** True when a word of the question and a word of the memo overlap (one contains the other; one-letter words only as a whole word). */
export function memoMatches(words: readonly string[], memo: string): boolean {
  const own = memoWords(memo);
  return words.some(word => own.some(mine => mine === word || (word.length >= 2 && mine.includes(word)) || (mine.length >= 2 && word.includes(mine))));
}
