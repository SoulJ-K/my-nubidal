import type { RecurrencePattern, RecurrenceRule, Weekday } from '../shared/schedule';

const dayLetters = '일월화수목금토';
const pad = (value: number) => String(value).padStart(2, '0');
export const localStamp = (date: Date) =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;

/** Human label for a weekday set; it is stored with the rule so old rows keep the words the user saw. */
export function describeDays(days: readonly Weekday[]): string {
  const set = new Set(days);
  if (set.size === 7) return '매일';
  if (set.size === 5 && [1, 2, 3, 4, 5].every(d => set.has(d as Weekday))) return '평일';
  if (set.size === 2 && set.has(0) && set.has(6)) return '주말';
  return `매주 ${[1, 2, 3, 4, 5, 6, 0].filter(d => set.has(d as Weekday)).map(d => dayLetters[d]).join('·')}`;
}

export type RecurrencePrefix = ({ days: Weekday[] } | { dayOfMonth: number }) & { rest: string; phrase: string } | { error: string } | null;

const monthlyCue = /(?:^|\s)(?:매월|매달)(?=\s|\d|$)/;
const monthlyDate = /(?:^|\s)(?:매월|매달)\s*(\d{1,2})\s*일(?:에|엔)?(?=\s|$)/;
const monthlyExclusion = /(?:^|\s)(?:\d{1,2}\s*월(?:에만|에는|은|는|엔|에|만|을)?|(?:공휴일|휴일|주말|평일)(?:만|은|는|에|을)?)\s*(?:빼고|빼\s*(?:줘|주세요)|제외|건너\s*뛰)/;
const monthlyDayCondition = /(?:^|\s)(?:공휴일|휴일|주말|평일)(?:인\s*경우|이라?면|일\s*때)(?:에?만)?(?=\s|$)/;
const monthlyFrequencyModifier = /(?:^|\s)(?:격월|두\s*달에\s*한\s*번|(?:홀수|짝수)\s*(?:달|월)(?:에)?만)(?=\s|$)/;
const monthlyLimit = /(?:^|\s)(?:(?:\d{4}\s*년\s*)?\d{1,2}\s*월(?:\s*\d{1,2}\s*일)?|\d{4}\s*년|\d{1,2}\s*일|(?:이번|다음)\s*달)\s*(?:부터|까지만|까지|만)(?=\s|$)/;
const simpleRepeat = /(?:^|\s)(?:매주\s+)?(매일|평일|주중|주말)(?:에는|에만|마다|에|엔|은|만)?(?=[\s,，]|$)/;

export function monthlyRepeatConditionMessage(text: string): string | undefined {
  if ((monthlyDate.test(text) || monthlyCue.exec(text)?.index === 0) &&
      (monthlyExclusion.test(text) || monthlyDayCondition.test(text) || monthlyLimit.test(text) || monthlyFrequencyModifier.test(text)))
    return '월간 반복은 매달 같은 날짜에 알릴 수 있어요. 특정 달이나 휴일을 빼거나 반복 간격·시작·종료 날짜를 지정하는 조건은 아직 등록할 수 없어요.';
}

/** Recognize a leading repeat phrase. Returns null when the sentence is a one-time request. */
export function takeRecurrencePrefix(text: string, options: { child?: boolean } = {}): RecurrencePrefix {
  if (/^(?:격주|격월)(?=\s|$)/.test(text))
    return { error: '격주·격월 간격은 아직 등록할 수 없어요. 매주 같은 요일이나 매월 같은 날짜로 적어 주세요.' };
  const simple = simpleRepeat.exec(text);
  const nonSimple = simple ? cut(text, simple) : text;
  // 금요일마다 and 매주 금요일마다 mean 매주 금요일: the child reads them, the baby is shown that form (2026-10-29).
  const perDay = /(?:^|\s)(?:매주\s*)?((?:[일월화수목금토](?:요일)?(?:\s*(?:,|·|와|과|및|그리고)?\s*)?)+)마다(?=\s|$)/.exec(nonSimple);
  if (perDay && !options.child)
    return { error: `「${perDay[0].trim()}」는 아직 못 알아들어요. 「매주 ${perDay[1].trim()}」처럼 적어 주세요. 예: 매주 금요일 오후 5시 주간 보고 리마인더` };
  const weekly = perDay ?? /(?:^|\s)매주(?:\s+((?:[일월화수목금토](?:요일)?(?:\s*(?:,|·|와|과|및|그리고)?\s*)?)+))?(?=\s|$)/.exec(nonSimple);
  const monthly = monthlyDate.exec(text);
  const conditionMessage = options.child ? monthlyRepeatConditionMessage(text) : undefined;
  if (conditionMessage) return { error: conditionMessage };
  // A bare 매달/매월 in the title of an otherwise valid weekly or daily request belongs to the title.
  if (monthly || (!simple && !weekly && monthlyCue.test(text))) {
    if (!options.child) return { error: '지금은 매일·평일·주말·매주 요일 반복만 지원합니다. 매월 반복은 어린이가 된 뒤에 등록할 수 있어요.' };
    const dayOfMonth = Number(monthly?.[1]);
    if (!monthly || dayOfMonth < 1 || dayOfMonth > 31)
      return { error: '매달 며칠인가요? 1~31일 중 하루를 적어 주세요. 예: 매달 25일 오후 6시 관리비 알려줘' };
    const rest = cut(text, monthly);
    if (simple || weekly || monthlyCue.test(rest) || /(?:^|\s)반복(?=\s|$)|마다(?=\s|$)/.test(rest))
      return { error: '반복 규칙은 하나만 적어 주세요. 예: 매달 25일 오후 6시 관리비 알려줘' };
    return { dayOfMonth, rest, phrase: monthly[0].trim() };
  }
  if (/(?:^|\s)매월|(?:^|\s)매달|(?:^|\s)반복(?=\s|$)|마다(?=\s|$)/.test(text) && !simple && !weekly)
    return { error: '지금은 매일·평일·주말·매주 요일 반복만 지원합니다. 예: 매일 오전 9시 약 알람, 매주 월수금 7시 운동 리마인더' };
  if (!simple && !weekly) return null;
  if (simple && (weekly || simpleRepeat.test(nonSimple))) return { error: '반복 규칙은 하나만 적어 주세요. 예: 매일 9시 또는 매주 월수금 9시' };
  if (simple) {
    if (/^\s*(?:빼고|제외|건너\s*뛰)/.test(text.slice(simple.index + simple[0].length)))
      return { error: '반복할 요일을 직접 적어 주세요. 예: 평일 오전 9시' };
    const days: Weekday[] = simple[1] === '매일' ? [0, 1, 2, 3, 4, 5, 6] : simple[1] === '평일' || simple[1] === '주중' ? [1, 2, 3, 4, 5] : [0, 6];
    return { days, rest: nonSimple.replace(/^[,，]\s*/, ''), phrase: simple[0].trim() };
  }
  const list = weekly![1]?.trim();
  if (!list) return { error: '매주 어느 요일인가요? 예: 매주 월수금 7시 운동 리마인더' };
  // Drop the 요일 suffix first: its 일 is a suffix letter, not Sunday.
  const days = [...new Set([...list.replace(/요일/g, '')].filter(ch => dayLetters.includes(ch)).map(ch => dayLetters.indexOf(ch) as Weekday))];
  if (!days.length) return { error: '매주 어느 요일인가요? 예: 매주 월수금 7시 운동 리마인더' };
  return { days, rest: cut(text, weekly!), phrase: weekly![0].trim() };
}

function cut(text: string, match: RegExpExecArray): string {
  return `${text.slice(0, match.index)} ${text.slice(match.index + match[0].length)}`.replace(/\s+/g, ' ').trim();
}

export interface Occurrence { dueAt: number; localDateTime: string; utcOffsetMinutes: number }
type OccurrenceClock = RecurrencePattern & Pick<RecurrenceRule, 'hour' | 'minute'>;

/** Resolve a clock on this local day only, rejecting missing and ambiguous DST times. */
export function occurrenceOnDay(day: Date, hour: number, minute: number): Occurrence | null {
  const target = `${localStamp(day).slice(0, 10)} ${pad(hour)}:${pad(minute)}`;
  const candidate = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute);
  if (localStamp(candidate) !== target) return null;
  const offsets = new Set<number>();
  for (let h = -26; h <= 26; h++) offsets.add(new Date(candidate.getTime() + h * 3600000).getTimezoneOffset());
  const nominal = Date.UTC(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute);
  const instants = [...offsets].map(o => nominal + o * 60000).filter(instant => localStamp(new Date(instant)) === target);
  if (instants.length !== 1) return null;
  return { dueAt: instants[0], localDateTime: target, utcOffsetMinutes: -candidate.getTimezoneOffset() };
}

/**
 * First eligible wall-clock occurrence strictly after `afterMs`.
 * A day whose target time falls in a DST gap or fold is skipped rather than moved.
 */
export function nextOccurrence(rule: OccurrenceClock, afterMs: number): Occurrence | null {
  return findOccurrence(rule, afterMs, 1);
}

/** Match the scheduler's used-date check against the saved local date, even after a time-zone change. */
export function nextAfterOccurrence(rule: OccurrenceClock, previous: Occurrence | undefined, afterMs: number,
  skippedDates?: ReadonlySet<string>): Occurrence | null {
  const reference = Math.max(afterMs, previous?.dueAt ?? afterMs);
  if ('dayOfMonth' in rule && previous) {
    // A timezone change can put the saved instant in a different month. A used month stays used.
    const [year, month] = previous.localDateTime.slice(0, 7).split('-').map(Number);
    const firstOfNextMonth = new Date(year, month, 1).getTime();
    return nextOccurrence(rule, Math.max(reference, firstOfNextMonth - 1));
  }
  const previousDate = previous?.localDateTime.slice(0, 10);
  let next = nextOccurrence(rule, reference);
  while (next) {
    const date = next.localDateTime.slice(0, 10);
    if (date !== previousDate && !skippedDates?.has(date)) break;
    next = nextOccurrence(rule, next.dueAt);
  }
  return next;
}

/** Latest allowed occurrence at or before `atMs`, for missed-run recovery. */
export function latestOccurrenceAtOrBefore(rule: OccurrenceClock, atMs: number, skippedDates?: ReadonlySet<string>): Occurrence | null {
  let latest = findOccurrence(rule, atMs, -1);
  while (latest && skippedDates?.has(latest.localDateTime.slice(0, 10)))
    latest = findOccurrence(rule, latest.dueAt - 1, -1);
  return latest;
}

function findOccurrence(rule: OccurrenceClock, referenceMs: number, direction: 1 | -1): Occurrence | null {
  const start = new Date(referenceMs);
  if ('dayOfMonth' in rule) {
    // Search eligible calendar months directly, including when a DST transition skips a candidate.
    for (let offset = 0; offset <= 24; offset++) {
      const first = new Date(start.getFullYear(), start.getMonth() + direction * offset, 1, 12);
      const lastDay = new Date(first.getFullYear(), first.getMonth() + 1, 0, 12).getDate();
      if (rule.dayOfMonth > lastDay && rule.shortMonth !== 'last-day') continue;
      const dayNumber = Math.min(rule.dayOfMonth, lastDay);
      const day = new Date(first.getFullYear(), first.getMonth(), dayNumber, 12);
      if (day.getDate() !== dayNumber) continue; // A timezone change may have removed the entire day.
      const occurrence = occurrenceOnDay(day, rule.hour, rule.minute);
      if (occurrence && (direction === 1 ? occurrence.dueAt > referenceMs : occurrence.dueAt <= referenceMs)) return occurrence;
    }
    return null;
  }
  start.setHours(12, 0, 0, 0);
  // A weekly rule can lose a whole week's only occurrence to a clock change.
  for (let offset = 0; offset <= 14; offset++) {
    const day = new Date(start); day.setDate(start.getDate() + direction * offset);
    if (!rule.days.includes(day.getDay() as Weekday)) continue;
    const occurrence = occurrenceOnDay(day, rule.hour, rule.minute);
    if (occurrence && (direction === 1 ? occurrence.dueAt > referenceMs : occurrence.dueAt <= referenceMs)) return occurrence;
  }
  return null;
}
