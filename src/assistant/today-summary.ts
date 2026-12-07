import { taskDate, type TaskRecord } from '../shared/task';
import type { PanelItem } from '../shared/assistant-panel';
import type { FollowupRecord } from '../shared/followup';
import type { DayRange, TodayLine, TodayNext, TodaySummary } from '../shared/today-summary';
import { readLinkBundle } from '../shared/bundle-links';
import { appLinkName, readAppLink } from '../shared/app-link';
import { normalizePageUrl } from '../shared/page-link';
import type { ScheduleRecord } from '../shared/schedule';

// Rule-only grammar: 오늘(은|의)? + one body below + optional short ending; the whole sentence must match.
const ending = '(?:\\s*(?:좀\\s*)?(?:어때요?|확인(?:해\\s*줘요?|해\\s*주세요)?|목록|알려\\s*(?:줘요?|주세요|줄래요?)|보여\\s*(?:줘요?|주세요|줄래요?)|뭐야|뭐예요|뭐에요|뭐\\s*있(?:어요?|나요?|니|지요?)|뭐\\s*남았(?:어요?|나요?|니|지요?)|있(?:어요?|나요?|니)))?';
// 2026-10-28: 알람·알림·리마인더 alone (no time) ask for that day's card — "오늘 알람" is a question, "오늘 7시 알람" a registration.
const noun = '(?:일정|할\\s*일|할\\s*거|스케줄|스케쥴|계획|알람(?:들)?|알림(?:들)?|리마인더(?:들)?|남은\\s*(?:일정|할\\s*일|일|거|알람|알림|리마인더))(?:\\s*(?:은|는|이|가))?';
const bodies = [
  '뭐\\s*있(?:어요?|나요?|니|지요?|을까요?)',
  '뭐\\s*해야\\s*(?:해요?|돼요?|되나요?|하지요?|하나요?|할까요?)',
  '뭐\\s*남았(?:어요?|나요?|니|지요?)',
  noun + ending,
];
const todayQuestion = new RegExp(`^오늘(?:은|의)?\\s*(?:${bodies.join('|')})$`);
// 2026-10-26 A3: the same bodies after 내일·모레·이번 주·다음 주·N일·N월 N일·YYYY-MM-DD.
const dayPrefix = '(오늘|내일|모레|이번\\s*주|다음\\s*주|(?:(\\d{1,2})\\s*월\\s*)?(\\d{1,2})\\s*일|(\\d{4})-(\\d{2})-(\\d{2}))(?:은|는|의|에는|에)?';
const dayQuestion = new RegExp(`^${dayPrefix}\\s*(?:${bodies.join('|')})$`);
const questionBody = new RegExp(`^(?:${bodies.join('|')})$`);

/** Recognize a lookup's body without extending which date prefixes can be queried. */
export function isScheduleQuestionBody(text: string): boolean {
  return questionBody.test(text);
}

/** Rule-only question match (no LLM). Whole sentence only, so "오늘 7시 알람" stays a schedule request. */
export function isTodayQuestion(input: unknown): boolean {
  if (typeof input !== 'string' || input.length > 100) return false;
  const text = input.trim().replace(/[?？!.~\s]+$/u, '').replace(/\s+/g, ' ');
  return todayQuestion.test(text);
}

const dayStart = (year: number, month: number, day: number) => new Date(year, month - 1, day).getTime();
/** Monday-based week: 이번 주 runs from today to the coming Monday, 다음 주 is the whole following week. */
function weekRange(now: number, next: boolean): { start: number; end: number } {
  const today = new Date(now);
  const [y, m, d] = [today.getFullYear(), today.getMonth() + 1, today.getDate()];
  const toMonday = 7 - (today.getDay() + 6) % 7;
  if (!next) return { start: dayStart(y, m, d), end: dayStart(y, m, d + toMonday) };
  return { start: dayStart(y, m, d + toMonday), end: dayStart(y, m, d + toMonday + 7) };
}
/**
 * Which day(s) a whole-sentence schedule question asks about, or null when it is not such a question.
 * N일 means this month, or next month once that day is over; N월 N일 means this year.
 */
export function parseDayQuestion(input: unknown, now: number): DayRange | null {
  if (typeof input !== 'string' || input.length > 100) return null;
  const text = input.trim().replace(/[?？!.~\s]+$/u, '').replace(/\s+/g, ' ');
  const match = dayQuestion.exec(text);
  if (!match) return null;
  // 이번주 and 이번 주 are the same word; the card shows the spaced form.
  const word = match[1].replace(/\s+/g, '').replace(/^(이번|다음)주$/, '$1 주');
  const today = new Date(now);
  const [y, m, d] = [today.getFullYear(), today.getMonth() + 1, today.getDate()];
  if (word === '오늘') return { ...localDay(now), scope: 'today', word };
  if (word === '내일' || word === '모레') {
    const start = dayStart(y, m, d + (word === '내일' ? 1 : 2));
    return { start, end: dayStart(y, m, d + (word === '내일' ? 2 : 3)), scope: 'day', word };
  }
  if (word === '이번 주' || word === '다음 주') return { ...weekRange(now, word === '다음 주'), scope: 'week', word };
  let year = y, month = m, day: number;
  if (match[4] !== undefined) [year, month, day] = [Number(match[4]), Number(match[5]), Number(match[6])];
  else {
    day = Number(match[3]);
    if (match[2] !== undefined) month = Number(match[2]);
    else if (dayStart(y, m, d) >= dayStart(y, m, day) && day !== d) { month += 1; if (month > 12) { month = 1; year += 1; } }
  }
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const start = dayStart(year, month, day);
  const date = new Date(start);
  if (date.getMonth() + 1 !== month || date.getDate() !== day) return null;
  const sameDay = start === dayStart(y, m, d);
  return { start, end: dayStart(year, month, day + 1), scope: sameDay ? 'today' : 'day', word: sameDay ? '오늘' : `${month}월 ${day}일` };
}

export const TODAY_QUESTION_HINT = "'오늘·내일·모레·이번 주'나 날짜로 시작하는 일정 질문만 알아들어요. 예: 오늘 뭐 있어?, 내일 일정, 28일 할 일";
const scheduleWord = /일정|할\s*일|할\s*거|스케줄|스케쥴|계획/;
// Only question-like sentences get the hint; statements such as "할 일이 너무 많아" stay ordinary talk.
const questionCue = /[?？]\s*$|뭐|알려|보여|있(?:어|나|니|지|을까)|어때|어떻게|확인|목록|남았|몇/;
const bareTopic = /^(?:(?:지금|내일|모레|이번\s*주|주말|오늘(?:은|의)?)\s*)?(?:남은\s*)?(?:일정|할\s*일|할\s*거|스케줄|스케쥴|계획|알람들?|알림들?|리마인더들?)[.!~]*$/;
// Words that mean the user is registering something, or naming a time, keep the existing schedule route.
const registering = /타이머|알람|알림|리마인더|등록|추가|잡아|넣어|만들어|오전|오후|정오|자정|\d|(?:한|두|세|네|다섯|여섯|일곱|여덟|아홉|열|열한|열두)\s*시/;

/**
 * The baby only reads questions that start with 오늘 (2026-10-21 decision; wider understanding is later growth).
 * A schedule question it cannot read gets a usage hint instead of an unrelated timer or time prompt.
 */
export function todayQuestionHint(input: unknown): string | null {
  if (typeof input !== 'string' || input.length > 100 || dayQuestion.test(input.trim().replace(/[?？!.~\s]+$/u, '').replace(/\s+/g, ' '))) return null;
  const text = input.trim();
  return scheduleWord.test(text) && !registering.test(text) && (questionCue.test(text) || bareTopic.test(text)) ? TODAY_QUESTION_HINT : null;
}

const kindLabel = { timer: '타이머', alarm: '알람', reminder: '리마인더' } as const;
const weekdays = ['일', '월', '화', '수', '목', '금', '토'];
const pad = (value: number) => String(value).padStart(2, '0');
const clock = (date: Date) => `${pad(date.getHours())}:${pad(date.getMinutes())}`;
const remaining = (ms: number) => {
  const seconds = Math.max(0, Math.ceil(ms / 1000)), hours = Math.floor(seconds / 3600);
  return (hours ? `${hours}:` : '') + `${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}`;
};

/** 곧 under a minute, then whole minutes rounded up: 45분 뒤, 1시간 뒤, 1시간 20분 뒤. */
export function timeUntil(ms: number): string {
  if (ms < 60000) return '곧';
  const minutes = Math.ceil(ms / 60000), hours = Math.floor(minutes / 60), rest = minutes % 60;
  return hours ? `${hours}시간${rest ? ` ${rest}분` : ''} 뒤` : `${minutes}분 뒤`;
}

/** Device-local day [00:00, next 00:00); constructing the next date keeps DST days correct. */
export function localDay(now: number): { start: number; end: number } {
  const day = new Date(now);
  return { start: new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime(),
    end: new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1).getTime() };
}

function summarizeWeek(dates: readonly string[], startDate: string, endDate: string): string {
  const byDate = new Map<string, number>();
  let inside = 0;
  let most = 0;
  for (const date of dates) {
    if (date < startDate || date >= endDate) continue;
    const count = (byDate.get(date) ?? 0) + 1;
    byDate.set(date, count);
    inside++;
    most = Math.max(most, count);
  }
  const total = `일정 ${dates.length}건`;
  if (!dates.length) return total;
  if (!inside) return `${total} · 조회 기간 내 0건`;
  const days = [...byDate.keys()].filter(date => byDate.get(date) === most).sort()
    .map(date => weekdays[new Date(`${date}T00:00:00Z`).getUTCDay()]);
  const qualifier = inside < dates.length ? '기간 내 ' : '';
  if (days.length === 1) return `${total} · ${qualifier}최다 ${days[0]}요일 (${most}건)`;
  return `${total} · ${qualifier}공동 최다 ${days.join('·')} 각 ${most}건`;
}

/**
 * Joins the panel items (already filtered by PanelController.state) with today's "했어요" results.
 * Order inside each group is by time; groups read attention → upcoming → timers → done.
 */
export function buildTodaySummary(items: readonly PanelItem[], followups: readonly FollowupRecord[], now: number,
  range: DayRange = { ...localDay(now), scope: 'today', word: '오늘' }, tasks: readonly TaskRecord[] = [],
  schedules: readonly ScheduleRecord[] = [], showChecklists = false, showWeeklyLine = false, remainingTasks = false): TodaySummary {
  const { start, end, scope, word } = range;
  // Answers still needed and timers belong to now, so they show only when the asked range contains now.
  const includesNow = now >= start && now < end;
  // Inside a single day the heading names the date, so lines carry the clock only; a week shows M/D too.
  const plain = scope === 'week' ? localDay(now) : { start, end };
  const at = (time: number) => {
    const date = new Date(time);
    return time >= plain.start && time < plain.end ? clock(date) : `${date.getMonth() + 1}/${date.getDate()} ${clock(date)}`;
  };
  // Waiting re-reminders: the list item's dueAt is the re-reminder time; the follow-up keeps the original time.
  const waiting = new Map(followups.filter(row => row.status === 'active' && row.nextReminderAt !== null).map(row => [`${row.kind}:${row.id}`, row.dueAt]));
  const link = ({ hasPage, appName, bundleLinkCount }: Pick<TodayLine, 'hasPage' | 'appName' | 'bundleLinkCount'>) =>
    ({ ...(hasPage ? { hasPage: true } : {}), ...(appName ? { appName } : {}), ...(bundleLinkCount ? { bundleLinkCount } : {}) });
  const line = (row: PanelItem, time: string, note: string): TodayLine => ({ key: `${row.kind}:${row.id}`, kind: row.kind, title: row.title, time, note,
    ...link(row), ...(scope !== 'day' && row.occurrenceKey ? {
      occurrenceKey: row.occurrenceKey,
      note: `${note} · ${row.recurrence ? `반복 (${row.recurrence.label})` : '일회성'}`,
    } : {}) });
  const attention: PanelItem[] = [], upcoming: PanelItem[] = [], timers: PanelItem[] = [];
  for (const row of items) {
    if (row.status === 'due' || waiting.has(`${row.kind}:${row.id}`)) { if (includesNow) attention.push(row); }
    else if (row.kind === 'timer') { if (includesNow) timers.push(row); }
    else if (row.status === 'pending' && row.dueAt >= start && row.dueAt < end && row.dueAt > now) upcoming.push(row);
  }
  const byTime = (a: PanelItem, b: PanelItem) => a.dueAt - b.dueAt || a.id.localeCompare(b.id);
  const shownAt = (row: PanelItem) => waiting.get(`${row.kind}:${row.id}`) ?? row.dueAt;
  upcoming.sort(byTime);
  // "다음" is the earliest of today's upcoming items and today's later re-reminders.
  const nextCandidates = [
    ...upcoming.map(row => ({ row, label: `${at(row.dueAt)} ${row.title}` })),
    ...attention.filter(row => waiting.has(`${row.kind}:${row.id}`) && row.dueAt >= now && row.dueAt < end)
      .map(row => ({ row, label: `${at(row.dueAt)} ${row.title} 다시 알림` })),
  ].sort((a, b) => a.row.dueAt - b.row.dueAt || a.row.id.localeCompare(b.row.id));
  const first = nextCandidates[0];
  const dayLabel = (time: number) => { const d = new Date(time); return `${d.getMonth() + 1}월 ${d.getDate()}일 (${weekdays[d.getDay()]})`; };
  const taskLine = (r: TaskRecord): TodayLine => ({key:`task:${r.id}`,kind:'task',title:r.text,time:r.date,note:r.status==='done'?'할 일 · 완료':'할 일 · 시각 없음',
    ...link({ hasPage: !!normalizePageUrl(r.pageUrl), appName: appLinkName(readAppLink(r.appPath)?.path),
      bundleLinkCount: r.linkBundle ? readLinkBundle(r.linkBundle).length : undefined }),

    ...(showChecklists ? { checklist: r.checklist ?? [] } : {})});
  const ordered = [...tasks].sort((a,b)=>a.date.localeCompare(b.date)||a.createdAt-b.createdAt||a.id.localeCompare(b.id));
  const startDate = taskDate(start), endDate = taskDate(end);
  const taskRows = ordered.filter(r=>r.status==='pending' && r.date>=startDate && (remainingTasks || r.date<endDate)).map(taskLine);
  const overdueTasks = scope==='today' ? ordered.filter(r=>r.status==='pending' && r.date<taskDate(now)).map(taskLine) : [];
  if (remainingTasks) return {
    scope, title: '남은 할 일', dateLabel: '', upcomingLabel: '', doneLabel: '',
    emptyText: '남은 할 일이 없어요.', tasks: taskRows, overdueTasks, empty: !taskRows.length && !overdueTasks.length,
    attention: [], upcoming: [], timers: [], done: [], next: null,
  };
  const empty = upcoming.length + attention.length + timers.length + taskRows.length + overdueTasks.length === 0;
  const linkedSchedules = new Map(schedules.filter(row => row.hasPage || row.appName || row.bundleLinkCount).map(row => [`${row.kind}:${row.id}`, row]));
  const finished = followups.filter(row => row.status === 'done' && row.completedAt !== null && row.completedAt >= start && row.completedAt < end)
    .sort((a, b) => a.completedAt! - b.completedAt! || a.id.localeCompare(b.id));
  const done: TodayLine[] = finished.map(row => ({ key: `${row.kind}:${row.id}`, kind: row.kind, title: row.title, time: at(row.completedAt!), note: `${kindLabel[row.kind]} · 했어요`,
      ...link(linkedSchedules.get(`${row.kind}:${row.id}`) ?? {}) }));
  const doneTasks = ordered.filter(r=>r.status==='done' && r.completedAt!>=start && r.completedAt!<end).map(taskLine);
  done.push(...doneTasks);
  // The total covers every schedule row; the busiest day uses only the displayed date within the range.
  const weeklyLine = scope === 'week' && word === '이번 주' && showWeeklyLine ? summarizeWeek([
    ...taskRows.map(row => row.time),
    ...overdueTasks.map(row => row.time),
    ...upcoming.map(row => taskDate(row.dueAt)),
    ...attention.filter(row => row.kind !== 'timer').map(row => taskDate(shownAt(row))),
    ...finished.filter(row => row.kind !== 'timer').map(row => taskDate(row.completedAt!)),
    ...doneTasks.map(row => row.time),
  ], startDate, endDate) : undefined;
  return {
    tasks:taskRows, overdueTasks,
    scope, title: `${word} 한눈에 보기`,
    dateLabel: scope === 'week' ? `${dayLabel(start)} ~ ${dayLabel(end - 1)}` : dayLabel(start),
    upcomingLabel: `${word} 예정`, doneLabel: `${word} 한 일`,
    ...(weeklyLine ? { weeklyLine } : {}),
    emptyText: empty ? (done.length ? `${word} ${scope === 'today' ? '남은 ' : ''}일정은 없고, ${done.length}개를 끝냈어요.` : `${word} ${scope === 'today' ? '남은 ' : ''}일정이 없어요.`) : '',
    attention: attention.sort((a, b) => shownAt(a) - shownAt(b) || a.id.localeCompare(b.id)).map(row => line(row, at(shownAt(row)), `${kindLabel[row.kind]} · ${
      waiting.has(`${row.kind}:${row.id}`) ? `다시 알림 ${at(row.dueAt)}` : row.acknowledged ? '알림 확인 · 결과 대기' : '시간 지남 · 미확인'}`)),
    upcoming: upcoming.map(row => line(row, at(row.dueAt), `${kindLabel[row.kind]} · 예정`)),
    timers: timers.sort((a, b) => Number(a.status === 'paused') - Number(b.status === 'paused') || byTime(a, b))
      .map(row => ({ ...line(row, row.status === 'paused' ? '정지' : at(row.dueAt),
        `타이머 · ${row.status === 'paused' ? '일시정지' : '진행 중'}`), remaining: remaining(row.remainingMs) })),
    done,
    next: first ? { key: `${first.row.kind}:${first.row.id}`, label: first.label, left: timeUntil(first.row.dueAt - now) } satisfies TodayNext : null,
    empty,
  };
}
