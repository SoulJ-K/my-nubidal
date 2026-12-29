import { containsSensitiveText } from './memo-request';
import { contextualScheduleText } from './time-parser';
import { parseTimerInput } from './timer';

type Failure = 'unavailable' | 'timeout' | 'filtered' | 'error';
export type AIProviderReply = { status: Failure } |
  { status: 'ok'; kind: 'schedule' | 'contextual-schedule' | 'timer' | 'edit' | 'unsupported' | 'chat' | 'unclear'; normalized: string; ask: string };
export interface AIProvider {
  available(signal: AbortSignal): Promise<boolean>;
  interpret(text: string, signal: AbortSignal): Promise<AIProviderReply>;
}
export type AIProposal = { kind: 'schedule'; text: string } |
  { kind: 'timer'; text: string; timer: NonNullable<ReturnType<typeof parseTimerInput>> };

const blocked = /핸드폰|휴대폰|스마트폰|폰으로|아이폰|아이패드|문자|이메일|메일로|카톡|카카오톡|캘린더|방해\s*금지|스톱워치|때까지|알리지\s*마|뜨지\s*마|울리지\s*마|끄지\s*마|취소|삭제|없애|지워|지우|변경|수정|바꿔|바꾸|미뤄|미루|옮겨|옮기|정지|멈춰|멈추|기억\s*해|메모\s*해|날씨|검색|또한|그리고|아니면|각각|두\s*개|따로따로|(?:^|\s)말고/;
// Prohibitions stay with the existing rules; a paraphrase must never reverse them.
const prohibition = /지\s*(?:마(?:라|요|세요|시오|십시오|시고)?|말(?:아(?:요|라)?|고|기|도록|라는|라고)?)(?=\s|$|[.!?,。！？]|줘|주(?:라|세요|십시오|실래|실|는)|줄(?:래|래요))|(?<!잊)지\s*않(?:게|도록|아|으)|(?:^|\s)(?:안|못)\s+(?=[가-힣])/;
// Conditions and exceptions fall outside a single unconditional timer or reminder.
const alternatingRepeat = /(?:^|\s)(?:격주|격월)(?=\s|$)/;
const constrained = /(?:오면|가면|되면|하면|있으면|없으면|(?:으라면|이라면|다면)|일\s*때|할\s*때|할\s*경우)(?=\s|$)|(?:^|\s)[가-힣]+만(?=\s|$)|(?:제외하고|빼고)(?=\s|$)/;
const dayWord = /(?:다다음\s*주|다담주|다음\s*주|담주|이번\s*주|다음\s*달|담달|이번\s*달|저번\s*주|지난\s*주|이번\s*주말|다음\s*주말|낼모레|그글피|글피|모레|모래|내일|낼|오늘|[일월화수목금토](?:요일|욜)|매일|평일|주중|주말|매주|매월|마다)(?=$|\s|[.!?？]|에|엔|에는|은|부터|까지)/g;
const clockPeriod = /(?:^|\s)(오전|오후|아침|새벽|저녁|밤|점심)(?=\s|\d|[가-힣]+시|$)/g;
const spokenNumbers = ['일이삼사오육칠팔구십백천만영공', '열두|열한|다섯|여섯|일곱|여덟|아홉|열|한|두|세|네'];
const unitPattern = new RegExp(
  `(?:^|[^\\p{L}\\d])((?:${spokenNumbers[1]}|[${spokenNumbers[0]}]+))\\s*(시간|시|분|초|개월|월|일|주|달)(?=$|[^\\p{L}]|에|뒤|후|쯤|만|반)`, 'gu');
const numbers = /\d+(?:\s*(시간|시|분|초|개월|월|일|주|달)(?![가-힣])|\s*(시간|시|분|초|개월|월|일|주|달)(?=에|뒤|후|쯤|만|반))?/g;

function same(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((part, i) => part === right[i]);
}

function timeAnchors(text: string): string[] {
  const digits = [...text.matchAll(numbers)].map(match => match[0].replace(/\s+/g, ''));
  const words = [...text.matchAll(unitPattern)].map(match => match[1] + match[2]);
  const clock = [...text.matchAll(/\d+:\d+|반(?=\s|$)/g)].map(match => match[0]);
  return [...digits, ...words, ...clock];
}

function dates(text: string): string[] {
  return [...text.matchAll(dayWord)].map(match => match[0].replace(/\s+/g, '')
    .replace(/^(낼모레|모래)$/, '모레').replace(/^낼$/, '내일').replace(/^다담주$/, '다다음주')
    .replace(/^담주$/, '다음주').replace(/^담달$/, '다음달').replace(/욜$/, '요일'));
}

// Preserve the user's wording for the actual subject, allowing ordinary Korean inflections.
function titleWords(text: string): string[] {
  return text.replace(dayWord, ' ').replace(clockPeriod, ' ').replace(numbers, ' ')
    .replace(unitPattern, ' ').replace(/(?:^|\s)(?:뒤|후|반)(?:에)?(?=\s|$)/g, ' ')
    .match(/[\p{L}]+/gu) ?? [];
}

function groundedTitle(source: string, title: string): boolean {
  const words = source.toLowerCase().match(/[\p{L}]+/gu) ?? [];
  return titleWords(title.toLowerCase()).every(word => {
    const stem = word.replace(/(?:하기|기|을|를|에게|은|는|이|가|에)$/u, '');
    return words.some(own => own === word || (stem.length >= 2 && own.startsWith(stem)) ||
      (word.endsWith('기') && stem.length === 1 && own.startsWith(stem)));
  });
}

const wake = /깨워|깨우|기상/;
const relative = /\d+\s*(?:분|시간)\s*(?:반\s*|\d+\s*분\s*)?(?:뒤|후|있다|이따)/;
const clockTime = new RegExp(`\\d{1,2}:\\d{2}|(?:\\d+|${spokenNumbers[1]})\\s*시(?=$|\\s|에|쯤|반)`, 'g');
const aliases = new Map([['낼모레', '모레'], ['낼', '내일'], ['모래', '모레'], ['다담주', '다다음 주']]);

function oneSentence(text: string): boolean {
  return !/[\p{C},，;；]/u.test(text) && !/[.!?。！？？]/.test(text.replace(/[.!?。！？？]+$/, ''));
}

export function eligibleForAI(text: string): boolean {
  const requests = text.match(/알람|리마인더|알림|알려\s*(?:줘|주세요|줄래|주라)|일정(?:을)?\s*추가\s*(?:해\s*)?(?:줘|주세요|줄래)/g);
  const contextual = !/[\p{C};；]/u.test(text) && requests?.length === 1 && !/타이머/.test(text);
  return text.length > 0 && text.length <= 200 && (oneSentence(text) || contextual) &&
    !blocked.test(text) && !prohibition.test(text) && !constrained.test(text) && !containsSensitiveText(text);
}

export function validateAIProposal(input: string, reply: AIProviderReply): AIProposal | null {
  if (reply.status !== 'ok') return null;
  const source = input.normalize('NFKC').trim();
  let text = reply.normalized.trim().normalize('NFKC');
  if (!eligibleForAI(source) || alternatingRepeat.test(source)) return null;
  if (reply.kind === 'contextual-schedule' || reply.kind === 'schedule') {
    const selected = contextualScheduleText(source.replace(/[.!?。！？]+$/, '').trim(),
      text.replace(/[.!?。！？]+$/, '').trim());
    if (selected) return { kind: 'schedule', text: selected };
    if (reply.kind === 'contextual-schedule') return null;
  }
  if ((reply.kind !== 'schedule' && reply.kind !== 'timer') || !oneSentence(source) || !oneSentence(text) ||
      !eligibleForAI(text) || alternatingRepeat.test(text)) return null;
  const periods = [...source.matchAll(clockPeriod)].map(match => match[1]);
  // A model-added day part can change an ambiguous clock into a specific instant.
  text = text.replace(clockPeriod, (full, period: string) => periods.includes(period) ? full : ' ').replace(/\s+/g, ' ').trim();
  if (!same(periods, [...text.matchAll(clockPeriod)].map(match => match[1])) ||
      !same(timeAnchors(source), timeAnchors(text)) || !same(dates(source), dates(text))) return null;

  if (reply.kind === 'schedule') {
    const suffix = /(?:^|\s)(알람|리마인더)$/.exec(text);
    if (!suffix || /타이머/.test(text)) return null;
    const sourceClocks = [...source.matchAll(clockTime)].length;
    const proposedClocks = [...text.matchAll(clockTime)].length;
    const sourceRelative = relative.test(source);
    if (sourceRelative !== relative.test(text) || sourceClocks !== proposedClocks ||
        sourceClocks + Number(sourceRelative) !== 1) return null;
    if ((wake.test(source) || /알람/.test(source)) && suffix[1] !== '알람') return null;
    if (/리마인더/.test(source) && suffix[1] !== '리마인더') return null;
    const body = text.slice(0, suffix.index).trim();
    if (!groundedTitle(source, body)) return null;
    text = text.replace(/(^|\s)(낼모레|낼|모래|다담주)(?=\s|$|에|엔|은)/g,
      (_, space: string, alias: string) => space + aliases.get(alias));
    return { kind: 'schedule', text };
  }

  if (dates(source).length || periods.length || /알람|알림|리마인더|알려|뒤|(?:\d+\s*(?:분|시간)\s*후)|있다|이따|\d\s*시(?!간)|\d+:\d+/.test(source)) return null;
  const timer = parseTimerInput(text);
  return timer && (timer.title === '타이머' ? /^\s*\d/.test(source) : groundedTitle(source, timer.title)) && /\d+\s*(시간|분|초)/.test(source) ? { kind: 'timer', text, timer } : null;
}

/** One request at a time. Cancellation invalidates pending output even if the provider ignores the signal. */
export class OnDeviceInterpretation {
  private active?: AbortController;
  constructor(private provider: AIProvider, private enabled: () => boolean, private record: (code: string) => void,
    private timeoutMs = 5000) {}

  cancel(): void {
    this.active?.abort();
    this.active = undefined;
  }

  async propose(text: string): Promise<AIProposal | null> {
    if (!this.enabled() || !eligibleForAI(text.normalize('NFKC'))) return null;
    this.cancel();
    const controller = new AbortController();
    this.active = controller;
    const signal = AbortSignal.any([AbortSignal.timeout(this.timeoutMs), controller.signal]);
    let reply: AIProviderReply = { status: 'error' };
    let stop!: () => void;
    try {
      const aborted = new Promise<AIProviderReply>(resolve => {
        stop = () => resolve({ status: 'timeout' });
        signal.addEventListener('abort', stop, { once: true });
      });
      reply = await Promise.race([aborted, this.provider.interpret(text, signal)]);
    } catch { /* Preserve the rule response. */ }
    finally { if (stop) signal.removeEventListener('abort', stop); }
    if (this.active !== controller || !this.enabled()) return null;
    this.active = undefined;
    const proposal = !signal.aborted ? validateAIProposal(text, reply) : null;
    this.record(proposal ? 'interpretation_ai_used' : `interpretation_ai_${signal.aborted ? 'timeout' : reply.status === 'ok' ? 'rejected' : reply.status}`);
    return proposal;
  }
}
