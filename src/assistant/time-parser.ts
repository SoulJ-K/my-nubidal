import type { RecurrenceRule, ScheduleDraft, SchedulePreview, ShortMonthPolicy } from '../shared/schedule';
import { describeDays, nextOccurrence, takeRecurrencePrefix } from './recurrence';
import { isScheduleQuestionBody, TODAY_QUESTION_HINT } from './today-summary';

const pad = (value: number) => String(value).padStart(2, '0');
const localStamp = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
const fail = (message: string): SchedulePreview => ({ ok: false, message });
const unrecognized = (message: string): SchedulePreview => ({ ok: false, message, unrecognized: true });
const hourWords = new Map<string, number>([
  ['한', 1], ['두', 2], ['세', 3], ['네', 4], ['다섯', 5], ['여섯', 6],
  ['일곱', 7], ['여덟', 8], ['아홉', 9], ['열', 10], ['열한', 11], ['열두', 12],
]);
const minuteDigits = new Map<string, number>([
  ['영', 0], ['일', 1], ['이', 2], ['삼', 3], ['사', 4], ['오', 5],
  ['육', 6], ['칠', 7], ['팔', 8], ['구', 9],
]);
/** 아침·새벽 mean the morning, 저녁·밤·점심 the afternoon; 점심 11시 is left to the user's confirm card. */
const morningWords = /^(?:오전|아침|새벽)$/;
const RELATIVE_MAX_MS = 48 * 3_600_000;

function minuteWord(value: string): number {
  if (minuteDigits.has(value)) return minuteDigits.get(value)!;
  const match = /^([일이삼사오])?십([일이삼사오육칠팔구])?$/.exec(value);
  if (!match) return NaN;
  return (match[1] ? minuteDigits.get(match[1])! : 1) * 10 + (match[2] ? minuteDigits.get(match[2])! : 0);
}

function clockMinute(time: RegExpExecArray): number {
  if (time[3] !== undefined) return Number(time[3]);
  if (time[5] === '반') return 30;
  const minute = time[5]?.replace(/분$/, '');
  return minute === undefined ? 0 : /^\d+$/.test(minute) ? Number(minute) : minuteWord(minute);
}

function take(text: string, match: RegExpExecArray): string {
  return `${text.slice(0, match.index)} ${text.slice(match.index + match[0].length)}`.replace(/\s+/g, ' ').trim();
}

const clockPattern = (spokenHour: string) => new RegExp(String.raw`(?:^|\s)(?:(오전|오후|아침|새벽|저녁|밤|점심)\s*)?(?:(\d{1,2}):(\d{2})분?|${spokenHour}(?:\s*(반|(?:\d+|[영일이삼사오육칠팔구십백천]+|한|두|세|네|다섯|여섯|일곱|여덟|아홉|열[한두세네]?)분))?)(?:에|쯤)?(?=\s|$)`);
const timePattern = clockPattern(String.raw`([가-힣]+|\d{1,2})시`);
const knownHours = [...hourWords.keys()].join('|');
const knownClockPattern = clockPattern(String.raw`(${knownHours}|\d{1,2})\s*시`);
const futureWeekdayTimePattern = clockPattern(String.raw`(${knownHours}|\d{1,2})\s+시`);

const relativePattern = /(?:^|\s)(?:(\d{1,2})\s*시간\s*(?:(반)|(\d{1,2})\s*분)?\s*|(\d{1,3})\s*분\s*)(?:뒤|후|있다가|이따가?)(?:에|쯤)?(?=\s|$)/;
const scheduleRegistration = /\s+일정(?:을)?\s*추가\s*(?:해\s*)?(?:줘요?|주세요|줄래요?)[.!?。！？\s]*$/;
/** Divert explicit 일정 additions with a clock, countdown, or repeat to the schedule preview. */
export function timedScheduleRegistration(input: string): string | null {
  const suffix = scheduleRegistration.exec(input);
  if (!suffix) return null;
  const body = input.slice(0, suffix.index).trim();
  if (!relativePattern.test(body) && !knownClockPattern.test(body) && !takeRecurrencePrefix(body, { child: true })) return null;
  return body;
}
const datePattern = /(?:^|\s)(오늘|내일|모레|\d{4}-\d{2}-\d{2}|(?:(\d{1,2})\s*월\s*)?(\d{1,2})\s*일)(?:은|에는|에)?(?=\s|$)/;
const taskPattern = /(?:^|\s)(알람|리마인더|알림|알려\s*(?:줘|주세요|줄래|주라))(?:\s*(?:해\s*줘|맞춰\s*줘|등록해\s*줘))?(?=\s|$)/;
// Match a refusal of the notification itself, leaving reminders such as 「창문 닫지 말라고 알려줘」 intact.
const notificationVerb = /(?:(?:알람|알림|리마인더)(?:을|를|은|는|도|이|가)?\s*(?:(?:설정|등록|예약)\s*하|(?:해|맞춰|보내|울려)\s*주|하|맞추|보내|울리|띄우|뜨)|알리|알려\s*주|울리|뜨)/;
const notificationRefusal = new RegExp(String.raw`${notificationVerb.source}\s*지\s*(?:마(?:세요|요|라|시오|십시오|시고)?|말(?:아(?:요|\s*줘요?|\s*주세요)?|고)|않(?:게|도록))(?=\s|$|[.!?,。！？])`);
/** 회의 끝나면, 끝난 뒤에, 밥 먹고 나서: the time is when something else ends (D-091 ①, child only). */
const endCue = /(?:끝나(?:면|고|는\s*대로)|끝난\s*(?:뒤|후|다음)|마치(?:면|고)|마친\s*(?:뒤|후|다음)|고\s*나(?:서|면))(?=\s|$|에)/;
/** The child fills a date-only request with this time while it is still ahead (D-091 ①). */
const FILLED_HOUR = 9;
/** 20일 오후 / 저녁 병원: a half of the day without an hour is the user's own vague time, so 오전 9시 is never filled. */
const dayPartWord = /(?:^|\s)(?:오전|오후|아침|새벽|저녁|밤|점심)(?:에|쯤)?(?=\s|$)/;
/** 화요일, 다음 주 금요일: a one-time weekday, possibly with a week word in front (2026-10-29). */
const weekdayPattern = /(?:^|\s)(?:(이번\s*주|다음\s*주|담주|다다음\s*주|저번\s*주|지난\s*주|이번|다음|오는|지난|저번)\s*)?([일월화수목금토])(?:요일|욜)(?:날)?(?:은|에는|에|엔)?(?=\s|$)/;
export const futureWeekdayPattern = /(?:^|\s)((?:다다음\s*주|\d+\s*주\s*(?:뒤|후))(?:에는|에|엔)?)\s*([일월화수목금토])(?:요일|욜)(?:날)?(?:은|에는|에|엔)?(?=\s|$|마다)/;
const unreadSpan = /(?:\d+|한|두|세|네)\s*(?:주|주일|달|개월)\s*(?:뒤|후)|일주일\s*(?:뒤|후)/;
const ambiguousWeek = /(?:^|\s)(?:[0-9０-９]+|몇|여러|한두|두세|세네|한|두|세|네|다섯|여섯|일곱|여덟|아홉|열|스무|[일이삼사오육칠팔구십백천만]+)\s*주(?:일)?\s*(?:쯤\s*|정도\s*)?(?:뒤|후|전)/;
/** Any other weekday word (월요일부터, a second weekday): it is never left in the content of a request read as today. */
const weekdayWord = /(?:^|\s)(\S*([일월화수목금토])(?:요일|욜)\S*)/;
/** Day words the reader does not know; left in the content, the request would silently land on today (2026-10-29). */
const unreadDay = /(?:^|\s)(글피|그글피|다다음\s*주|다음\s*주|이번\s*주|담주|저번\s*주|지난\s*주|다음\s*달|담달|이번\s*달)(?:에|에는|은|엔)?(?=\s|$)/;
/** 이번 주말 is one weekend; without this the 주말 inside it is read as the 주말 repeat. */
const oneWeekend = /(?:^|\s)((?:이번|다음|담|다다음|오는|지난|저번)\s*주말)/;
const dateExample = '날짜로 적어 주세요. 예: 11월 3일 오후 3시 회의 알람';
const contextualBoundary = /[.!?。！？,，]\s*|(?:인데|는데|잡혀서|때문에|하기로 해서)\s+/g;
const contextualEnding = /(?:이고|인데|는데|고|서|때문에|했어|혔어|됐어|있어|없어|이야|예요|어요|습니다)\s*$/;
const minuteOfHour = /^(\d{1,2})\s*분(?:에|쯤)\s+/;
const minuteWithoutHour = /(?:^|\s)\d{1,2}\s*분(?:에|쯤)(?=\s|$)/;
const beforeEvent = /(?:^|\s)\d+\s*(?:분|시간)\s*전(?:에|쯤)?(?=\s|$)/;
const contextualCondition = /(?:일\s*때|할\s*때|인\s*경우|이면|오면|있으면|없으면|한해서|빼고|제외하고)(?=\s|$)/;
export interface ParseOptions {
  /** After the child scene (D-091): a missing time is filled or asked for instead of refused. */
  child?: boolean;
  shortMonth?: ShortMonthPolicy;
}

type ScheduleContext = { background: string; referenceMinute?: number };

function scheduleDay(text: string): RegExpExecArray | null {
  return datePattern.exec(text) ?? futureWeekdayPattern.exec(text) ?? weekdayPattern.exec(text);
}

function contextualParts(context: string, command: string) {
  const background = context.replace(/[.!?。！？,，\s]+$/, '').trim();
  if (!background || taskPattern.test(background) || scheduleRegistration.test(background) || /타이머/.test(background) ||
      !(taskPattern.test(command) || scheduleRegistration.test(command)) ||
      contextualCondition.test(`${background} ${command}`)) return null;
  if (!(knownClockPattern.test(command) || relativePattern.test(command) || minuteOfHour.test(command))) return null;
  const repeat = takeRecurrencePrefix(background, { child: true });
  if (repeat && !('error' in repeat) && !repeat.rest) return null;
  if ([scheduleDay(background), knownClockPattern.exec(background)].some(match => match?.[0] === background)) return null;
  return { background, command };
}

/** The model may select the request clause verbatim, but it cannot supply a new date, time, or action. */
export function contextualScheduleText(source: string, command: string): string | null {
  if (!source.endsWith(command) || command.length >= source.length) return null;
  const context = source.slice(0, -command.length);
  if (!/[\s,.!?。！？]$/.test(context) ||
      !(/[,.!?。！？]\s*$/.test(context) || contextualEnding.test(context))) return null;
  const parts = contextualParts(context, command);
  return parts && `${parts.background}. ${parts.command}`;
}

function readContextualSchedule(id: string, text: string, now: number, options: ParseOptions): SchedulePreview | null {
  for (const boundary of [...text.matchAll(contextualBoundary)].reverse()) {
    const end = boundary.index + boundary[0].length;
    const parts = contextualParts(text.slice(0, end), text.slice(end).trim());
    if (!parts) continue;
    const { background } = parts;
    const timingContext = background.replace(/[.!?。！？,，]+(?=\s|$)/g, ' ');
    const registration = timedScheduleRegistration(parts.command);
    let command = registration && !taskPattern.test(registration) ? `${registration} 리마인더` : parts.command;
    let referenceMinute: number | undefined;
    const minute = minuteOfHour.exec(command);
    if (minute) {
      const reference = knownClockPattern.exec(timingContext);
      if (!reference || knownClockPattern.test(take(timingContext, reference)) || Number(minute[1]) > 59)
        return fail('알림은 몇 시 몇 분에 울릴까요? 예: 오후 6시 20분');
      referenceMinute = clockMinute(reference);
      if (!Number.isInteger(referenceMinute) || referenceMinute > 59)
        return fail('일정 시각을 확인해 주세요. 분은 0~59 사이로 적어 주세요.');
      const referenceHour = reference[2] ?? reference[4];
      const clock = reference[2] === undefined
        ? `${reference[1] ? `${reference[1]} ` : ''}${referenceHour}시 ${minute[1]}분`
        : `${reference[1] ? `${reference[1]} ` : ''}${referenceHour}:${pad(Number(minute[1]))}`;
      command = `${clock} ${command.slice(minute[0].length)}`;
    }
    const repeat = takeRecurrencePrefix(command, { child: options.child });
    // A countdown starts now. An independently specified date or repeat owns its own day.
    if (!repeat && !scheduleDay(command) && !relativePattern.test(command)) {
      const backgroundDay = scheduleDay(timingContext);
      const repeatInBackground = takeRecurrencePrefix(timingContext, { child: options.child });
      const withoutDay = backgroundDay ? take(timingContext, backgroundDay) : timingContext;
      if (oneWeekend.test(timingContext) || unreadSpan.test(withoutDay) || unreadDay.test(withoutDay) ||
          /(?:^|\s)(?:어제|그제|글피|낼|낼모레|모래)(?:은|에|엔)?(?=\s|$)/.test(withoutDay) ||
          scheduleDay(withoutDay) || (backgroundDay && repeatInBackground))
        return fail('어느 날짜에 알릴까요? 알림을 울릴 날짜와 시각을 알려 주세요.');
      if (repeatInBackground && 'error' in repeatInBackground) return fail(repeatInBackground.error);
      const inherit = backgroundDay?.[0].trim() ?? repeatInBackground?.phrase;
      if (inherit) command = `${inherit} ${command}`;
    }
    const reply = parseScheduleCore(id, command, now, options, { background, referenceMinute });
    if (!reply.ok && reply.clarification) {
      return { ...reply, clarification: { choices: reply.clarification.choices.map(choice => ({
        ...choice, input: `${background}. ${choice.input}`,
      })) } };
    }
    return reply.ok && reply.filledTime ? fail('알림은 몇 시에 울릴까요? 예: 오후 6시 20분') : reply;
  }
  return null;
}

function meridiemChoice(text: string, spokenTime: string, hour: number, minute: number, morningPassed = false): SchedulePreview {
  const position = text.indexOf(spokenTime);
  if (position < 0) return fail('오전·오후 중 어느 때인가요?');
  const clock = `${hour}:${pad(minute)}`;
  const message = morningPassed ? `오전 ${clock} 알림 시각은 이미 지났어요. 오후 ${clock}에 알릴까요? 아직 저장하지 않았습니다.`
    : '오전·오후 중 어느 때인가요? 시간만 선택해 주세요. 아직 저장하지 않았습니다.';
  const periods = morningPassed ? ['오후'] : ['오전', '오후'];
  return { ok: false, message,
    clarification: { choices: periods.map(meridiem => ({
      label: `${meridiem} ${clock}`,
      input: `${text.slice(0, position)}${meridiem} ${text.slice(position)}`,
    })) } };
}

/**
 * Bounded grammar, no LLM. One-time (today, 내일, 모레, N일, N월 N일, YYYY-MM-DD, or a relative N분·N시간 뒤)
 * or a weekday/monthly repeat. A sentence with a time and a task but no 알람/리마인더 word is proposed
 * as a reminder; every result still goes through the confirm card before anything is stored (D-055).
 */
export function parseSchedule(id: string, input: unknown, now: number, options: ParseOptions = {}): SchedulePreview {
  if (typeof input !== 'string' || input.length > 200 || !input.trim())
    return fail('날짜·시각·알림 내용을 200자 안으로 적어 주세요.');
  return parseScheduleCore(id, input, now, options);
}

function parseScheduleCore(id: string, input: string, now: number, options: ParseOptions, context?: ScheduleContext): SchedulePreview {
  const background = context?.background;
  const source = input.trim().replace(/[.!?。！？]+$/, '').trim();
  const registration = timedScheduleRegistration(source);
  const text = registration ?? source;
  // A request ending in delete/change words is about an existing item; never turn it into a new one.
  if (/(?:삭제|취소|지워|지우|없애|수정|변경|바꿔|미뤄|일시\s*정지)\s*(?:해|해\s*줘|줘|주세요|해\s*주세요)?$/.test(text))
    return fail('등록된 알림을 지우거나 바꾸는 건 아직 말로 할 수 없어요. 입력창 아래 「진행 중」 목록에서 취소해 주세요. 새 알림이라면 할 일을 알림 종류 앞에 적어 주세요. 예: 오후 3시 예약 취소 전화 리마인더');
  // Out of scope for now: say so plainly instead of registering something else (2026-10-16 baseline A16·A17).
  if (/핸드폰|휴대폰|스마트폰|폰으로/.test(text))
    return fail('핸드폰으로 알리는 건 아직 못 해요. 이 Mac에서만 알려 드릴 수 있어요. 핸드폰 부분을 빼고 다시 적어 주시면 등록할게요.');
  if (/(?:문자|이메일|메일|카톡|카카오톡)(?:으)?로\s*(?:알려|보내|알림|리마인드)/.test(text))
    return fail('문자나 메일로 알리는 건 아직 못 해요. 이 Mac에서만 알려 드릴 수 있어요.');
  if (/때까지\s*계속|(?:그만|확인|답)(?:하라고|할|할\s*때|하기\s*전)\s*까지/.test(text))
    return fail('확인할 때까지 계속 알리는 건 아직 못 해요. 알림 뒤 다시 알림은 입력창의 결과 카드에서 고를 수 있어요. 그 부분을 빼고 다시 적어 주세요.');
  if (/방해\s*금지/.test(text))
    return fail('알림을 잠시 멈추는 방해 금지는 아직 못 해요. 지금은 목록에서 알림을 하나씩 취소할 수 있어요.');
  if (notificationRefusal.test(text))
    return fail('알림을 등록하지 않았어요. 이미 등록한 알림은 「진행 중」 목록에서 취소할 수 있어요.');
  if (/\d\s*일\s*(?:뒤|후)/.test(text))
    return fail('며칠 뒤는 아직 못 알아들어요. 날짜를 적어 주세요. 예: 29일 오전 9시 서류 제출 리마인더');
  if (options.child && background === undefined) {
    const offset = beforeEvent.exec(text);
    if (offset && (registration || taskPattern.test(text)) && !knownClockPattern.test(text.slice(offset.index + offset[0].length)))
      return fail('알림은 몇 시에 울릴까요? 일정 몇 분 전이라는 표현은 알림 시각으로 적어 주세요.');
    const contextual = readContextualSchedule(id, source, now, options);
    if (contextual) return contextual;
    const withoutClocks = text.replace(new RegExp(knownClockPattern.source, 'g'), ' ');
    if (minuteWithoutHour.test(withoutClocks) && (registration || taskPattern.test(text)))
      return unrecognized('알림은 몇 시 몇 분에 울릴까요? 예: 오후 6시 20분');
  }
  const weekend = oneWeekend.exec(text);
  if (weekend) return fail(`「${weekend[1]}」처럼 한 번뿐인 주말은 아직 못 알아들어요. ${dateExample}. 주말마다 반복이면 「주말 오전 9시 청소 알림」처럼 적어 주세요.`);
  const repeat = takeRecurrencePrefix(text, { child: options.child });
  if (repeat && 'error' in repeat) return fail(repeat.error);
  const futureWeekday = options.child ? futureWeekdayPattern.exec(text) : null;
  const afterFutureWeekday = futureWeekday ? take(text, futureWeekday) : text;
  if (futureWeekday && /^\d/.test(futureWeekday[1]) && /(?:[+−~–-]|\d\s*(?:,|또는|이나|에서))\s*$/.test(text.slice(0, futureWeekday.index)))
    return fail(`며칠인지 정할 수 있도록 몇 주 뒤와 요일을 하나씩 적어 주세요. ${dateExample}`);
  if (unreadSpan.test(afterFutureWeekday) || (options.child && (futureWeekday || weekdayWord.test(text)) && ambiguousWeek.test(afterFutureWeekday)))
    return fail(options.child
      ? `이 날짜 표현은 아직 못 알아들어요. 몇 주 뒤는 「2주 뒤 금요일」처럼 숫자와 요일 하나를 함께 적어 주세요. ${dateExample}`
      : `몇 주·몇 달 뒤는 아직 못 알아들어요. ${dateExample}`);
  const dayRange = /(?:^|\s)([일월화수목금토](?:요일|욜)?\s*[~\-–]\s*[일월화수목금토](?:요일|욜)?)(?=\s|$|에|까지|마다)/.exec(text);
  if (dayRange)
    return fail(`「${dayRange[1]}」 같은 요일 범위는 아직 못 알아들어요. 평일마다라면 「평일 오전 9시 …」, 여러 요일이면 「매주 월수금 …」처럼 적어 주세요.`);
  const body = repeat ? repeat.rest : text;
  const monthly = repeat && 'dayOfMonth' in repeat;
  const relative = relativePattern.exec(body);
  const dateMatch = datePattern.exec(body);
  if (futureWeekday && (repeat || relative || dateMatch))
    return fail('몇 주 뒤 요일과 다른 날짜·상대 시각·반복을 함께 쓸 수 없어요. 날짜를 정하는 말은 하나만 적어 주세요.');
  if (futureWeekday && isScheduleQuestionBody(afterFutureWeekday)) return fail(TODAY_QUESTION_HINT);
  if (relative && repeat) return fail('몇 분 뒤와 반복은 함께 쓸 수 없어요. 반복이면 요일과 시각을, 한 번이면 몇 분 뒤인지만 적어 주세요.');
  if (relative && dateMatch) {
    const message = '몇 분 뒤와 날짜는 함께 쓸 수 없어요. 둘 중 하나만 적어 주세요.';
    if (options.child && !background && taskPattern.test(body) && contextualEnding.test(body.slice(0, relative.index)))
      return unrecognized(message);
    return fail(message);
  }
  if (monthly && (dateMatch || unreadDay.test(body) || weekdayWord.test(body)))
    return fail('월간 반복에는 매달 같은 날짜 하나만 적어 주세요. 예: 매달 25일 오후 6시 관리비 알려줘');
  if (repeat && dateMatch) return fail('반복 알림에는 날짜 대신 요일을 적어 주세요. 예: 매주 월수금 7시 운동 리마인더');
  // 다음 달 30일 would read as this month's 30일, and 이번 달 N일 must not roll into next month.
  const monthWord = dateMatch && dateMatch[2] === undefined ? /(?:^|\s)((?:이번|다음|담|다다음)\s*달)\s*$/.exec(body.slice(0, dateMatch.index)) : null;
  if (monthWord && !/^이번/.test(monthWord[1]))
    return fail(`「${monthWord[1]}」처럼 달을 말로 한 날은 아직 못 알아들어요. 몇 월인지 적어 주세요. 예: 11월 30일 오후 3시 회의 알람`);
  // A weekday is read only where no date, repeat or 몇 분 뒤 already says the day; elsewhere it is part of the content.
  const dayless = !repeat && !relative && !dateMatch;
  const weekday = dayless ? futureWeekday ?? weekdayPattern.exec(body) : null;
  const afterWeekday = weekday ? take(body, weekday) : body;
  const leftover = dayless ? unreadDay.exec(afterWeekday) : null;
  if (leftover) return unrecognized(`「${leftover[1].replace(/\s+/g, ' ')}」처럼 말한 날은 아직 못 알아들어요. ${dateExample}`);
  const stray = dayless ? weekdayWord.exec(afterWeekday) : null;
  // The child reads a weekday as the day (2026-10-29); the baby says it cannot yet (D-091 2).
  if ((weekday || stray) && !options.child)
    return fail(`요일로 말한 날은 아직 못 알아들어요. ${dateExample}. 매주라면 「매주 ${(weekday ?? stray)![2]}요일」로 적고, 할 일 이름 속 요일이라면 앞에 「오늘」을 붙여 주세요.`);
  if (stray) return unrecognized(`「${stray[1]}」처럼 말한 날은 아직 못 알아들어요. ${dateExample}`);
  const weekdayDay = weekday ? weekdayDate(weekday, now) : undefined;
  if (typeof weekdayDay === 'string') return fail(weekdayDay);
  // The words that say the day, if any: the filled time and an end-time answer go right after them.
  const dayWords = dateMatch ?? weekday;

  let rest = body;
  let hour = 0, minute = 0;
  let meridiem: '오전' | '오후' | undefined;
  let spokenHour = false;
  let relativeDueAt: number | undefined;
  // The choice buttons re-insert 오전/오후 before the spoken time, so keep its exact text.
  let spokenTimeText = '';
  // Set when the child filled 오전 9시 for a date-only request: a new time goes between these halves.
  let filledTime: { before: string; after: string } | undefined;
  const named = weekday ? `${weekday[1] ? `${weekday[1].replace(/\s+/g, ' ')} ` : ''}${weekday[2]}요일 ` :
    dateMatch && dateMatch[1] !== '오늘' ? `${dateMatch[1].replace(/\s+/g, ' ').trim()} ` : '';
  const askTime = () => fail(`${named}몇 시인가요? 예: 18:30, 오후 6시 반`);
  if (relative) {
    rest = take(body, relative);
    if (knownClockPattern.test(rest)) return fail('몇 분 뒤와 시각은 함께 쓸 수 없어요. 둘 중 하나만 적어 주세요.');
    const hours = relative[1] !== undefined ? Number(relative[1]) : 0;
    const minutes = relative[4] !== undefined ? Number(relative[4]) : relative[2] ? 30 : relative[3] !== undefined ? Number(relative[3]) : 0;
    const ms = hours * 3_600_000 + minutes * 60_000;
    if (!Number.isSafeInteger(ms) || ms <= 0) return fail('몇 분 뒤인지 1분 이상으로 적어 주세요. 예: 10분 뒤 물 마시기 알려줘');
    if (ms > RELATIVE_MAX_MS) return fail('몇 분·시간 뒤는 48시간 안까지만 받아요. 더 뒤라면 날짜와 시각을 적어 주세요.');
    // Whole minutes: the card shows HH:MM, so the saved instant must not hide stray seconds.
    relativeDueAt = Math.ceil((now + ms) / 60_000) * 60_000;
  } else {
    if (dayWords) rest = take(body, dayWords);
    const time = (futureWeekday || monthly ? futureWeekdayTimePattern.exec(rest) : null) ??
      (background ? knownClockPattern.exec(rest) : null) ?? timePattern.exec(rest);
    // The baby asks for the time as before; the child asks when an event ends, or fills a date-only request (D-091 ①).
    if (!time && options.child && !repeat && endCue.test(rest))
      return { ok: false, asksEndTime: true, message: `${named}몇 시에 끝나요? 끝나는 시각을 적어 주시면 그때 알려 드릴게요. 예: 오후 4시, 16:30. 실제로 끝났는지는 알 수 없어요. 아직 저장하지 않았습니다.` };
    // A question (내일 비 와?) is not a request unless it names one (알려줄래?); it is asked about as before.
    const question = /[?？]\s*$/.test(input) && !taskPattern.test(rest);
    if (!time && !(options.child && dayWords && !dayPartWord.test(rest) && !question)) return askTime();
    if (time) {
      hour = time[2] !== undefined ? Number(time[2]) : hourWords.get(time[4]!) ?? Number(time[4]);
      minute = clockMinute(time);
      meridiem = time[1] ? (morningWords.test(time[1]) ? '오전' : '오후') : undefined;
      if (!Number.isInteger(hour) || !Number.isInteger(minute) || minute > 59 || (meridiem ? hour < 1 || hour > 12 : hour > 23))
        return fail('시각 범위를 확인해 주세요. 24시간은 00:00~23:59, 오전·오후는 1~12시입니다.');
      if (meridiem) hour = hour % 12 + (meridiem === '오후' ? 12 : 0);
      spokenHour = !meridiem && time[4] !== undefined && hour >= 1 && hour <= 12;
      rest = take(rest, time);
      if (futureWeekday && knownClockPattern.test(rest)) return fail('시각은 한 번만 적어 주세요.');
      if (spokenHour) spokenTimeText = time[0].trim();
    } else {
      hour = FILLED_HOUR;
      const end = dayWords!.index + dayWords![0].length;
      filledTime = { before: body.slice(0, end).trim(), after: body.slice(end).trim() };
    }
  }

  // A known date, repeat, or relative time owns the date slot. Keep words such as 「모래 사기」 in the title.
  // Without one, an unread alias must not silently turn an intended future request into today's reminder.
  const aliasWithoutDay = dayless && !weekday &&
    /(?:^|\s)(?:낼모레|낼|모래|다담주)(?:에|엔|은)?(?=\s|$|[.!?？])/.test(text);
  const aliasBeforeWeekday = weekday && /(?:^|\s)다담주\s*$/.test(body.slice(0, weekday.index));
  if (aliasWithoutDay || aliasBeforeWeekday)
    return options.child ? unrecognized(dateExample) : fail(dateExample);

  const taskMatch = taskPattern.exec(rest);
  let kind: 'alarm' | 'reminder' | 'tell';
  let assumed = false;
  let requestedContent: string;
  if (taskMatch) {
    kind = taskMatch[1] === '알람' ? 'alarm' : taskMatch[1].startsWith('알려') ? 'tell' : 'reminder';
    requestedContent = take(rest, taskMatch);
  } else {
    // No alarm/reminder word: a time plus a task reads as a reminder, confirmed on the card.
    requestedContent = rest;
    if (!requestedContent.trim()) return fail('알람인지 리마인더인지 알려 주세요. 예: 내일 오후 3시 리마인더 서류 확인');
    kind = 'reminder'; assumed = true;
  }
  requestedContent = requestedContent.replace(/\s*(?:해\s*줘|알려\s*줘|해\s*주세요|알려\s*주세요)[.!?]*$/, '')
    .trim().replace(/(을|를)$/, '');
  const remainingTiming = requestedContent.replace(/[.!?。！？,，]+(?=\s|$)/g, ' ');
  if (datePattern.test(remainingTiming) || /(?:^|\s)(?:알람|리마인더|알림)(?=\s|$)/.test(remainingTiming) ||
      knownClockPattern.test(remainingTiming) || relativePattern.test(remainingTiming)) {
    const message = '알림을 울릴 날짜와 시각이 어느 쪽인지 알려 주세요. 입력한 문장은 그대로 남겨두었습니다.';
    if (options.child && background === undefined && (taskMatch || registration) && !monthly)
      return unrecognized(`${message} 알림을 한 번씩만 등록할 수 있어요.`);
    return fail(background ? message : '날짜·시각·알림 종류는 한 번씩만 적어 주세요. 입력한 문장은 그대로 남겨두었습니다.');
  }
  if (kind === 'tell') kind = requestedContent ? 'reminder' : 'alarm';
  const content = requestedContent || background || (kind === 'alarm' ? '알람' : '');
  if (!content) return fail('무엇을 알려드릴까요? 리마인더 뒤에 할 일을 적어 주세요.');
  if (content.length > 120) return fail('알림 내용은 120자 안으로 적어 주세요.');
  const kindNote = assumed ? '리마인더로 알아들었어요. ' : '';
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  if (relativeDueAt !== undefined) {
    const date = new Date(relativeDueAt);
    const draft: ScheduleDraft = { id, kind, content, dueAt: relativeDueAt, localDateTime: localStamp(date),
      timeZone, utcOffsetMinutes: -date.getTimezoneOffset() };
    return { ok: true, draft, message: `${kindNote}${localStamp(date).slice(11)}에 알려 드릴게요. 시각·내용을 확인한 뒤 등록해 주세요. 아직 저장하지 않았습니다.` };
  }
  if (repeat) {
    // Every allowed day has both instants of a spoken 1–12 hour, so the user must choose.
    if (spokenHour) return meridiemChoice(text, spokenTimeText, hour, minute);
    let rule: RecurrenceRule;
    if ('dayOfMonth' in repeat) {
      const { dayOfMonth } = repeat;
      const shortMonth = dayOfMonth >= 29 ? options.shortMonth : null;
      if (shortMonth === undefined)
        return { ok: false, shortMonthDay: dayOfMonth,
          message: `매달 ${dayOfMonth}일에 알려 드릴게요. ${dayOfMonth}일이 없는 달에는 어떻게 할까요? 아직 저장하지 않았습니다.` };
      const suffix = shortMonth === 'last-day' ? ' (없는 달은 말일)' : shortMonth === 'skip' ? ' (없는 달은 건너뜀)' : '';
      rule = { dayOfMonth, shortMonth, hour, minute, label: `매달 ${dayOfMonth}일${suffix}` };
    } else {
      rule = { days: repeat.days, hour, minute, label: describeDays(repeat.days) };
    }
    const first = nextOccurrence(rule, now);
    if (!first) return fail('다음 회차의 시각을 찾지 못했습니다. 시간대의 시각 변경을 확인해 주세요.');
    const draft: ScheduleDraft = { id, kind, content, dueAt: first.dueAt, localDateTime: first.localDateTime,
      timeZone, utcOffsetMinutes: first.utcOffsetMinutes, recurrence: rule };
    return { ok: true, draft, message: `${kindNote}반복 규칙·시각·내용을 확인한 뒤 등록해 주세요. 다음 회차는 ${first.localDateTime}입니다. 아직 저장하지 않았습니다.` };
  }

  let year: number, month: number, day: number;
  const requested = dateMatch?.[1] ?? '오늘';
  const local = new Date(now);
  local.setHours(12, 0, 0, 0);
  if (weekdayDay) {
    ({ year, month, day } = weekdayDay);
  } else if (requested === '오늘' || requested === '내일' || requested === '모레') {
    if (requested !== '오늘') local.setDate(local.getDate() + (requested === '내일' ? 1 : 2));
    [year, month, day] = [local.getFullYear(), local.getMonth() + 1, local.getDate()];
  } else if (/^\d{4}-/.test(requested)) {
    [year, month, day] = requested.split('-').map(Number);
  } else {
    // N일 means this month, or next month once that whole day has passed; N월 N일 means this year.
    day = Number(dateMatch![3]);
    year = local.getFullYear();
    if (dateMatch![2] !== undefined) {
      month = Number(dateMatch![2]);
      if (month < 1 || month > 12 || day < 1 || day > 31) return fail('존재하는 날짜인지 확인해 주세요. 예: 11월 3일');
      if (new Date(year, month - 1, day, 23, 59).getTime() <= now)
        return fail(`${month}월 ${day}일은 이미 지났어요. 내년이라면 연도까지 YYYY-MM-DD로 적어 주세요.`);
    } else {
      month = local.getMonth() + 1;
      if (day < 1 || day > 31) return fail('존재하는 날짜인지 확인해 주세요. 예: 28일 오전 9시');
      if (new Date(year, month - 1, day, 23, 59).getTime() <= now) {
        if (monthWord) return fail(`이번 달 ${day}일은 이미 지났어요. 다음 달이라면 몇 월인지 적어 주세요. 예: ${month % 12 + 1}월 ${day}일`);
        month += 1; if (month > 12) { month = 1; year += 1; }
      }
    }
  }
  if (year < 1000 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31)
    return fail('존재하는 날짜를 YYYY-MM-DD로 적어 주세요.');
  // A spoken 1–12 o'clock has two possible instants. The request time and
  // explicit date can eliminate one; otherwise the user must choose.
  if (spokenHour) {
    const morning = hour % 12;
    const afternoon = morning + 12;
    const isFuture = (candidateHour: number, candidateMinute: number) => {
      const probe = new Date(year, month - 1, day, candidateHour, candidateMinute);
      return localStamp(probe) === `${year}-${pad(month)}-${pad(day)} ${pad(candidateHour)}:${pad(candidateMinute)}` && probe.getTime() > now;
    };
    const candidates = [morning, afternoon].filter(candidate => isFuture(candidate, minute));
    if (candidates.length > 1) return meridiemChoice(text, spokenTimeText, hour, minute);
    // A missed reminder doesn't rule out a morning event that is still ahead.
    const referenceMinute = context?.referenceMinute;
    if (candidates[0] === afternoon && referenceMinute !== undefined &&
        new Date(year, month - 1, day, morning, minute).getTime() <= now && isFuture(morning, referenceMinute))
      return meridiemChoice(text, spokenTimeText, hour, minute, true);
    if (candidates.length === 1) hour = candidates[0];
  }
  const target = `${year}-${pad(month)}-${pad(day)} ${pad(hour)}:${pad(minute)}`;
  const date = new Date(year, month - 1, day, hour, minute);
  // Date normalizes invalid dates and DST gaps; reject rather than silently move them.
  if (localStamp(date) !== target) return fail('존재하지 않는 날짜·시각입니다. 날짜 또는 시간대의 시각 변경을 확인해 주세요.');
  // Find both instants during a DST fold, including half-hour transitions.
  const offsets = new Set<number>();
  for (let h = -26; h <= 26; h++) offsets.add(new Date(date.getTime() + h * 3600000).getTimezoneOffset());
  const nominal = Date.UTC(year, month - 1, day, hour, minute);
  const matches = [...offsets].map(offset => nominal + offset * 60000)
    .filter(instant => localStamp(new Date(instant)) === target);
  if (matches.length !== 1) return fail('시간대 변경으로 두 번 오는 시각입니다. 겹치지 않는 다른 시각을 정해 주세요.');
  // The filled 오전 9시 is only a suggestion: once it has passed, ask as before.
  if (filledTime && date.getTime() <= now) return askTime();
  if (date.getTime() <= now) {
    if (context?.referenceMinute !== undefined)
      return fail('이미 지난 알림 시각이에요. 알림을 울릴 새 날짜와 시각을 알려 주세요.');
    // Only an implicit "today" may be offered as tomorrow; an explicit date is the user's word.
    if (!dateMatch && !weekday) return { ok: false, message: '오늘은 이미 지난 시각이에요. 내일 같은 시각으로 할까요? 시간만 선택해 주세요. 아직 저장하지 않았습니다.',
      clarification: { choices: [{ label: `내일 ${pad(hour)}:${pad(minute)}`, input: `내일 ${text}` }] } };
    // A bare 화요일 said on a Tuesday after that time may mean next week's; the user picks it, it is never moved silently.
    if (weekday && !weekdayDay!.explicit) {
      const name = `${weekday[2]}요일`;
      return { ok: false, message: `오늘이 ${name}인데 그 시각은 지났어요. 다음 주 ${name}로 할까요? 시간만 선택해 주세요. 아직 저장하지 않았습니다.`,
        clarification: { choices: [{ label: `다음 주 ${name} ${pad(hour)}:${pad(minute)}`,
          input: `${text.slice(0, weekday.index)} 다음 주 ${text.slice(weekday.index).trim()}`.trim() }] } };
    }
    return fail('이미 지난 시각입니다. 입력한 문장은 그대로 두었습니다. 새 날짜·시각을 알려 주세요. 내일로 자동 변경하지 않았습니다.');
  }
  const draft: ScheduleDraft = { id, kind, content, dueAt: date.getTime(), localDateTime: target,
    timeZone, utcOffsetMinutes: -date.getTimezoneOffset() };
  // The card shows only YYYY-MM-DD, so a weekday read as a date is spelled out.
  const dayNote = weekday ? `${month}월 ${day}일(${weekday[2]})로 읽었어요. ` : '';
  if (filledTime) return { ok: true, draft, filledTime,
    message: `${kindNote}${dayNote}시각을 말하지 않아 그날 오전 9시로 채웠어요. 다른 시각이면 아래에서 바꿔 주세요. 아직 저장하지 않았습니다.` };
  return { ok: true, draft, message: `${kindNote}${dayNote}날짜·시각·내용을 확인한 뒤 등록해 주세요. 아직 저장하지 않았습니다.` };
}

const dayLetters = '일월화수목금토';
/**
 * The day a child reads from a weekday (2026-10-29): 화요일 is the nearest one from today (today included), and
 * Explicit week offsets count Monday-based weeks, like the A3 day questions.
 */
function weekdayDate(match: RegExpExecArray, now: number): { year: number; month: number; day: number; explicit: boolean } | string {
  const name = `${match[2]}요일`;
  const week = match[1]?.replace(/\s+/g, '').replace(/(?:에는|에|엔)$/, '');
  const local = new Date(now);
  local.setHours(12, 0, 0, 0);
  const target = dayLetters.indexOf(match[2]), today = local.getDay();
  let offset: number;
  if (!week) offset = (target - today + 7) % 7;
  else {
    const number = /^(\d+)주(?:뒤|후)$/.exec(week);
    let weeks: number;
    if (number) {
      weeks = Number(number[1]);
      if (!Number.isSafeInteger(weeks) || weeks < 1) return `몇 주 뒤인지 1 이상의 숫자로 적어 주세요. ${dateExample}`;
    } else if (week === '이번주') weeks = 0;
    else if (week === '다음주' || week === '담주') weeks = 1;
    else if (week === '다다음주') weeks = 2;
    else return `「${match[1].replace(/\s+/g, ' ')} ${name}」은 언제인지 헷갈려요. 「이번 주 ${name}」이나 「다음 주 ${name}」, 또는 날짜로 적어 주세요.`;
    offset = (target + 6) % 7 - (today + 6) % 7 + weeks * 7;
    if (offset < 0) return `이번 주 ${name}은 이미 지났어요. 다음 주라면 「다음 주 ${name}」로 적어 주세요.`;
  }
  if (!Number.isFinite(local.setDate(local.getDate() + offset)) || local.getFullYear() > 9999)
    return `지원하는 날짜 범위를 벗어났어요. ${dateExample}`;
  if (local.getDay() !== target) return '시간대 변경으로 그 날짜가 없어요. 다른 날짜를 적어 주세요.';
  return { year: local.getFullYear(), month: local.getMonth() + 1, day: local.getDate(), explicit: week !== undefined };
}

/**
 * The child's answer to 「몇 시에 끝나요?」 (D-091 ①): a lone time (4시, 오후 4시 반쯤, 16:30) or 「30분 뒤」 goes into the
 * waiting sentence, right after its date when it has one, and the joined sentence is read as usual. Anything else
 * is a new request (null). Whether the event really ended is never checked.
 */
export function joinEndTime(question: string, answer: unknown): string | null {
  if (typeof answer !== 'string' || answer.length > 40) return null;
  const spoken = answer.trim().replace(/[.!?]+$/, '').replace(/\s*끝(?:나요|나|날\s*거(?:예요|야)?)$/, '').trim();
  const lone = (pattern: RegExp) => { const match = pattern.exec(` ${spoken}`); return match !== null && take(` ${spoken}`, match) === ''; };
  if (!spoken || !(lone(timePattern) || lone(relativePattern))) return null;
  const date = datePattern.exec(question);
  const end = date ? date.index + date[0].length : 0;
  return `${question.slice(0, end)} ${spoken} ${question.slice(end)}`.replace(/\s+/g, ' ').trim();
}
