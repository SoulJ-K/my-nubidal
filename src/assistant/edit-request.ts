import type { RecurrenceRecord, ScheduleRecord } from '../shared/schedule';
import type { EditCandidate } from '../shared/assistant-panel';
import { monthlyRepeatConditionMessage } from './recurrence';

/**
 * Rule-only reading of "change an existing alarm/reminder" sentences (2026-10-26 A2, D-087):
 * cancel (취소·삭제·지워·없애·빼), move to a clock time (4시 반으로 바꿔·수정·옮겨·미뤄), or shift by a span
 * (30분 미뤄·늦춰·당겨). The sentence names the item by words of its content, its time, its day or its kind;
 * the matching items come back as candidates and the user picks one (or all) on a button. Nothing is
 * changed here, and timers stay with the list buttons.
 */
export type EditAction = 'cancel' | 'reschedule';
export interface EditRequest {
  action: EditAction;
  /** Title words. A move requires all of them; cancellation keeps the existing any-word search. */
  words: string[];
  kind?: 'alarm' | 'reminder';
  /** 오늘 / 내일 / 모레 relative to the request time. */
  day?: { offset: 0 | 1 | 2; word: string };
  /** A weekday names the pending occurrence, without moving it to another date. */
  weekday?: number;
  repeatOnly?: true;
  /** The item's own time, used to pick it out: 오후 3시 회의 알람 삭제. */
  clock?: { hour: number; minute: number; spoken?: true };
  all: boolean;
  /** Move to this wall-clock time on the item's own day. */
  to?: { hour: number; minute: number; spoken: boolean; text: string };
  /** Shift by this many ms (negative for 당겨). */
  deltaMs?: number;
}
export type EditParse = { ok: true; request: EditRequest } | { ok: false; message: string };

const hourWords = new Map<string, number>([['한', 1], ['두', 2], ['세', 3], ['네', 4], ['다섯', 5], ['여섯', 6], ['일곱', 7], ['여덟', 8], ['아홉', 9], ['열', 10], ['열한', 11], ['열두', 12]]);
const clockSource = '(?:(오전|오후|아침|새벽|저녁|밤|점심)\\s*)?(?:(\\d{1,2}):(\\d{2})분?|(\\d{1,2}|한|두|세|네|다섯|여섯|일곱|여덟|아홉|열|열한|열두)\\s*시(?:\\s*(반|\\d{1,2})분?)?)';
const toPattern = new RegExp(`(?:^|\\s)${clockSource}\\s*(?:으로|로)(?=\\s|$)`);
const clockPattern = new RegExp(`(?:^|\\s)${clockSource}(?:에|쯤)?(?=\\s|$)`);
const deltaPattern = /(?:^|\s)(\d{1,3})\s*(분|시간)(?:\s*(?:뒤로|후로|더|만|씩|정도))?(?=\s|$)/;
const pausePattern = /일시\s*정지|잠시\s*(?:멈|꺼)|멈춰|음소거|끄고\s*싶/;
const cancelVerb = /^(?:취소|삭제|지워|지우|없애|빼|지울래|없애줘)(?!됐|되었|졌|된|되)(?:해|줘|해\s*줘|주세요|해\s*주세요|라|요|해라|하자|할래|하고\s*싶어)?$/;
const moveVerb = /^(?:미뤄|미루|미룰래|늦춰|늦추|당겨|당기|바꿔|바꾸|변경|수정|옮겨|옮기|조정)(?!졌|됐|되었|된)\S*$/;
const statusCancel = /^\S*(?:취소|삭제)(?:됐|되었|되서|돼서)\S*$/;
const statusMove = /^\S*(?:미뤄|연기|변경|바뀌|밀려)(?:졌|됐|되었|어서)\S*$/;
const kindWord = /^(알람|알림|리마인더|일정|스케줄|스케쥴)(?:들)?(?:이나|이랑|과도|이|을|과|와|도|만|은|는|랑)?$/;
const dayWord = /^(오늘|내일|모레)(?:은|는|의|에|로|자)?$/;
const weekdayWord = /^([일월화수목금토])(?:요일|욜)(?:은|는|의|에|마다)?$/;
const namedWeek = /(?:^|\s)(?:다다음|다담|이번|다음|담|오는|지난|저번|금|차|익|전)\s*주(?:에는|엔|에|은|는|의)?(?=\s|$|말|[일월화수목금토](?:요일|욜))/;
const relativeWeek = /(?:^|\s)(?:(?:이번|다음|오는|지난|저번)\s*(?=[일월화수목금토](?:요일|욜))|(?:\d+|몇|한|두|세|네)\s*주\s*(?:뒤|후|전|째|차|(?=[일월화수목금토](?:요일|욜))))/;
const allWord = /^(?:모두|전부|다|모조리|싹|전체)$/;
const repeatScopeWords = /(?:^|\s)(?:이번\s*회차만|이번(?:\s*회차)?부터\s*계속)(?=\s|$)/g;
const filler = new Set(['관련', '관련된', '관련해서', '그', '해당', '이름으로', '되어있는', '되어', '있는', '좀', '제발', '그리고', '하고', '및', '이번', '이거', '그거', '저거', '것', '거', '해줘', '해', '줘', '주세요', '확인하고', '확인', '설정된', '등록된', '등록한', '설정한', '맞춰둔', '맞춘', '걸어둔', '걸어놓은', '해둔', '해놓은', '예정', '시간', '시각', '잡힌', '잡아둔', '같이', '함께', '거랑', '것도', '다른', '나머지', '밑에', '위에', '그냥']);
const particle = /(과|와|들|을|를|이|가|은|는|의|로|으로|에|도|만|이랑|랑|까지)$/;
// Particles that may be dropped from a two-letter word for matching (약을 → 약); 의·에·로 stay because 회의·가게 end in them.
const looseParticle = /(을|를|이|가|은|는|도|만|과|와|랑)$/;
const lonePiece = /^[이가은는을를의도만에로과와들다그저것좀더]$/;
const politeEnding = /^(?:줘요|줄래|줄래요|주실래요)$/;

function clockOf(match: RegExpExecArray): { hour: number; minute: number; spoken: boolean } | null {
  let hour = match[2] !== undefined ? Number(match[2]) : hourWords.get(match[4]!) ?? Number(match[4]);
  const minute = match[3] !== undefined ? Number(match[3]) : match[5] === '반' ? 30 : match[5] !== undefined ? Number(match[5]) : 0;
  const meridiem = match[1] ? (/^(?:오전|아침|새벽)$/.test(match[1]) ? 'am' : 'pm') : undefined;
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || minute > 59 || (meridiem ? hour < 1 || hour > 12 : hour > 23)) return null;
  if (meridiem) hour = hour % 12 + (meridiem === 'pm' ? 12 : 0);
  return { hour, minute, spoken: !meridiem && match[4] !== undefined && hour >= 1 && hour <= 12 };
}
const cut = (text: string, match: RegExpExecArray) => `${text.slice(0, match.index)} ${text.slice(match.index + match[0].length)}`.replace(/\s+/g, ' ').trim();

const editText = (input: string) => input.trim().replace(/[.,!?？]+/g, ' ').replace(/\s+/g, ' ').trim();

/** Qualify the destination clock, even if an earlier clock in the same sentence is written the same way. */
export function editClockChoices(input: string, target: NonNullable<EditRequest['to']>) {
  const text = editText(input);
  return ['오전', '오후'].map(period => ({
    label: `${period} ${target.hour}:${String(target.minute).padStart(2, '0')}`,
    input: text.replace(toPattern, match => `${match.startsWith(' ') ? ' ' : ''}${period} ${match.trimStart()}`),
  }));
}

/** null when the sentence is not about an existing item at all. */
export function parseEditRequest(input: unknown): EditParse | null {
  if (typeof input !== 'string' || input.length > 200) return null;
  const text = editText(input);
  if (!text) return null;
  const tokens = text.split(' ');
  // Korean puts the verb last: only the final meaningful token can be the cancel/move verb, so "예약 취소 전화 리마인더"
  // (a new reminder whose content contains 취소) is not a request about an existing item.
  const lastIndex = (() => { let i = tokens.length - 1; while (i > 0 && (filler.has(tokens[i]) || politeEnding.test(tokens[i]))) i--; return i; })();
  const verbToken = tokens[lastIndex];
  const hasCancel = cancelVerb.test(verbToken), hasMove = moveVerb.test(verbToken);
  const saidCancelled = tokens.some(t => statusCancel.test(t)), saidMoved = tokens.some(t => statusMove.test(t));
  if (pausePattern.test(text) && !hasCancel && !hasMove)
    return { ok: false, message: '알림 일시정지는 아직 못 해요. 지금은 취소하거나 시각을 바꿀 수 있어요. 예: 회의 알람 취소해, 회의 알람 4시 반으로 바꿔줘' };
  if (!hasCancel && !hasMove && !saidCancelled && !saidMoved) return null;
  if (hasCancel && verbToken.startsWith('빼')) {
    const conditionMessage = monthlyRepeatConditionMessage(text);
    if (conditionMessage) return { ok: false, message: conditionMessage };
  }
  if (/타이머/.test(text) && !/알람|알림|리마인더|일정/.test(text))
    return { ok: false, message: '타이머는 입력창 아래 「진행 중」 목록의 버튼으로 취소하거나 다시 시작할 수 있어요.' };

  let rest = text;
  const to = toPattern.exec(rest);
  let target: EditRequest['to'];
  if (to) {
    const clock = clockOf(to);
    if (!clock) return { ok: false, message: '옮길 시각을 확인해 주세요. 24시간은 00:00~23:59, 오전·오후는 1~12시입니다.' };
    target = { ...clock, text: to[0].trim().replace(/\s*(?:으로|로)$/, '') };
    rest = cut(rest, to);
  }
  const clockMatch = clockPattern.exec(rest);
  let clock: NonNullable<ReturnType<typeof clockOf>> | undefined;
  if (clockMatch) {
    const value = clockOf(clockMatch);
    if (!value) return { ok: false, message: '시각을 확인해 주세요. 24시간은 00:00~23:59, 오전·오후는 1~12시입니다.' };
    clock = value;
    rest = cut(rest, clockMatch);
  }
  let deltaMs: number | undefined;
  const delta = deltaPattern.exec(rest);
  if (delta && (hasMove || saidMoved) && !target) {
    const amount = Number(delta[1]) * (delta[2] === '시간' ? 3_600_000 : 60_000);
    deltaMs = tokens.some(t => /^당겨|^당기/.test(t)) ? -amount : amount;
    rest = cut(rest, delta);
  }
  // "회의 미뤄졌어" alone says the event moved but not where to; ask rather than guess (and never read it as a cancel).
  if (!hasCancel && !hasMove && !saidCancelled && saidMoved && !target && deltaMs === undefined)
    return { ok: false, message: '언제로 옮길지 알려 주세요. 예: 회의 알람 4시 반으로 바꿔줘, 회의 알람 30분 미뤄줘' };
  const action: EditAction = hasMove || (!hasCancel && saidMoved && (target || deltaMs !== undefined)) ? 'reschedule' : 'cancel';
  if (action === 'reschedule' && !target && deltaMs === undefined)
    return { ok: false, message: '언제로 옮길지 알려 주세요. 예: 회의 알람 4시 반으로 바꿔줘, 약 리마인더 30분 미뤄줘' };
  if (action === 'cancel' && hasMove && !target && deltaMs === undefined && !hasCancel)
    return { ok: false, message: '언제로 옮길지 알려 주세요. 예: 회의 알람 4시 반으로 바꿔줘' };
  if (action === 'reschedule' && (namedWeek.test(rest) || relativeWeek.test(rest)))
    return { ok: false, message: '주를 지정해 바꾸려면 「진행 중」 목록에서 회차를 확인해 주세요.' };

  let weekday: number | undefined, repeatOnly = false;
  const clockMove = action === 'reschedule' && target !== undefined;
  if (clockMove) {
    // A sentence may mention a scope, but the repeat editor always requires an explicit selection.
    const withoutScope = rest.replace(repeatScopeWords, ' ');
    repeatOnly = rest !== withoutScope;
    rest = withoutScope;
  }
  const words: string[] = []; let kind: EditRequest['kind']; let kinds = 0; let day: EditRequest['day']; let all = false;
  for (const raw of rest.split(' ')) {
    if (!raw) continue;
    if (cancelVerb.test(raw) || moveVerb.test(raw) || statusCancel.test(raw) || statusMove.test(raw) || politeEnding.test(raw)) continue;
    if (action === 'reschedule' && /^(?:반복|매주)$/.test(raw)) { repeatOnly = true; continue; }
    const kindMatch = kindWord.exec(raw);
    if (kindMatch) {
      if (/들$/.test(raw)) all = true;
      if (kindMatch[1] === '알람') { kind = kinds++ ? undefined : 'alarm'; }
      else if (kindMatch[1] === '리마인더') { kind = kinds++ ? undefined : 'reminder'; }
      else kinds++;
      continue;
    }
    const dayMatch = dayWord.exec(raw);
    if (dayMatch) { day = { offset: dayMatch[1] === '오늘' ? 0 : dayMatch[1] === '내일' ? 1 : 2, word: dayMatch[1] }; continue; }
    const weekdayMatch = action === 'reschedule' && weekdayWord.exec(raw);
    if (weekdayMatch) {
      const value = '일월화수목금토'.indexOf(weekdayMatch[1]);
      if (weekday !== undefined && weekday !== value)
        return { ok: false, message: '어느 요일에 있는 알림을 바꿀지 하나만 알려 주세요.' };
      weekday = value;
      if (raw.endsWith('마다')) repeatOnly = true;
      continue;
    }
    if (allWord.test(raw)) { all = true; continue; }
    if (filler.has(raw)) continue;
    let word = raw;
    if (/들$/.test(word) && word.length > 2) { all = true; word = word.slice(0, -1); }
    const stripped = word.replace(particle, '');
    word = stripped.length >= 2 ? stripped : word;
    if (filler.has(word) || !word || lonePiece.test(word) || /^\d+$/.test(word)) continue;
    words.push(word);
  }
  if (kinds > 1) kind = undefined;
  const originalClock = clock && { hour: clock.hour, minute: clock.minute, ...(action === 'reschedule' && clock.spoken ? { spoken: true as const } : {}) };
  return { ok: true, request: { action, words, kind, day, clock: originalClock, all, to: target, deltaMs,
    ...(weekday === undefined ? {} : { weekday }), ...(repeatOnly ? { repeatOnly: true } : {}) } };
}

const pad = (n: number) => String(n).padStart(2, '0');
const normal = (s: string) => s.replace(/\s+/g, '').toLowerCase();
const dayStart = (now: number, offset: number) => { const d = new Date(now); return new Date(d.getFullYear(), d.getMonth(), d.getDate() + offset).getTime(); };
const clockLabel = (hour: number, minute: number) => `${pad(hour)}:${pad(minute)}`;

function editLinkDetails(row: ScheduleRecord): string {
  if (row.bundleLinkCount) return ` · 연결 ${row.bundleLinkCount}개`;
  return [row.appName && ` · 앱 ${row.appName}`, row.hasPage && ' · 웹페이지 연결됨'].filter(Boolean).join('');
}

/**
 * Items the request can mean. One-time and repeat occurrences are listed as rows; for a cancel, an occurrence of a
 * repeat is replaced by its rule (stopping the repeat), because "약 알람 삭제" means the whole thing, not today's ring.
 * Empty list = nothing matched; null = the sentence does not say which item (no words, time, day or 모두).
 */
export function findEditCandidates(request: EditRequest, rows: readonly ScheduleRecord[], rules: readonly RecurrenceRecord[], now: number,
  editableRepeats: ReadonlySet<string> = new Set()): EditCandidate[] | null {
  if (!request.words.length && !request.clock && !request.day && request.weekday === undefined && !request.all) return null;
  const live = rows.filter(row => request.action === 'reschedule'
    ? row.status === 'pending' && row.dueAt > now
    : row.status === 'pending' || row.status === 'due');
  // A word matches as typed, or without a trailing particle when that leaves something (약을 → 약).
  const forms = (word: string) => { const loose = word.replace(looseParticle, ''); return loose && loose !== word ? [word, loose] : [word]; };
  const terms = request.words.map(word => forms(normal(word)));
  const clockHit = (hour: number, minute: number) => {
    const clock = request.clock;
    return !clock || clock.minute === minute && (clock.spoken ? clock.hour % 12 === hour % 12 : clock.hour === hour);
  };
  const dayHit = (dueAt: number) => !request.day || dueAt >= dayStart(now, request.day.offset) && dueAt < dayStart(now, request.day.offset + 1);
  const kindHit = (kind: 'alarm' | 'reminder') => !request.kind || request.kind === kind;
  const out: EditCandidate[] = [];
  const seenRules = new Set<string>();
  for (const row of live.sort((a, b) => a.dueAt - b.dueAt)) {
    const date = new Date(row.dueAt);
    const key = `${row.kind}:${row.id}`;
    const repeatMove = row.recurrence && request.action === 'reschedule';
    const content = normal(row.content);
    const hits = (term: string[]) => term.some(form => content.includes(form));
    if ((request.repeatOnly && !row.recurrence) || !kindHit(row.kind) || !clockHit(date.getHours(), date.getMinutes()) || !dayHit(row.dueAt) ||
        (request.weekday !== undefined && date.getDay() !== request.weekday) ||
        (terms.length && !(request.action === 'reschedule' ? terms.every(hits) : terms.some(hits)))) continue;
    if (row.recurrence && request.action === 'cancel') {
      const rule = rules.find(r => r.id === row.recurrence!.id && r.status === 'active');
      if (rule && !seenRules.has(rule.id)) {
        seenRules.add(rule.id);
        out.push({ key: `rule:${rule.id}`, label: `${rule.content}`, detail: `${rule.label} ${pad(rule.hour)}:${pad(rule.minute)} 반복 멈추기` });
      }
      continue;
    }
    if (repeatMove) {
      const rule = rules.find(rule => rule.id === row.recurrence!.id && rule.status === 'active');
      const target = request.to;
      if (rule && target && editableRepeats.has(key)) {
        out.push({ key, label: row.content,
          detail: `${rule.label} ${clockLabel(rule.hour, rule.minute)} · ${row.kind === 'alarm' ? '알람' : '리마인더'} · 이번 회차 ${row.localDateTime}${editLinkDetails(row)}`,
          repeatTime: { id: row.id, kind: row.kind, dueAt: row.dueAt, clock: clockLabel(target.hour, target.minute) } });
      }
      continue;
    }
    const suffix = request.action === 'reschedule' ? editLinkDetails(row) : row.status === 'due' ? ' · 시간 지남' : '';
    out.push({ key, label: row.content, detail: `${row.kind === 'alarm' ? '알람' : '리마인더'} ${row.localDateTime}${suffix}` });
  }
  return out;
}

/** The wall-clock instant the item moves to, or a message when it cannot. Keeps the item's own calendar day. */
export function movedInstant(request: EditRequest, row: ScheduleRecord, now: number): { dueAt: number; localDateTime: string; utcOffsetMinutes: number } | { message: string } {
  let date: Date;
  if (request.deltaMs !== undefined) date = new Date(row.dueAt + request.deltaMs);
  else if (request.to) {
    const base = new Date(row.dueAt);
    let hour = request.to.hour;
    if (request.to.spoken) {
      // 4시 on the item's day: prefer the first instant still ahead of now; both ahead → the caller asks AM/PM.
      const ahead = [hour % 12, hour % 12 + 12].filter(h => new Date(base.getFullYear(), base.getMonth(), base.getDate(), h, request.to!.minute).getTime() > now);
      if (ahead.length > 1) return { message: 'AMBIGUOUS' };
      if (ahead.length === 1) hour = ahead[0];
    }
    date = new Date(base.getFullYear(), base.getMonth(), base.getDate(), hour, request.to.minute);
  } else return { message: '언제로 옮길지 알려 주세요.' };
  const localDateTime = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (request.to && (date.getHours() !== request.to.hour % 24 && !request.to.spoken)) return { message: '존재하지 않는 시각입니다. 시간대의 시각 변경을 확인해 주세요.' };
  if (date.getTime() <= now) return { message: `${localDateTime}은 이미 지난 시각이에요. 더 뒤의 시각을 알려 주세요.` };
  return { dueAt: date.getTime(), localDateTime, utcOffsetMinutes: -date.getTimezoneOffset() };
}
