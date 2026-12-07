import { isCasualTodayStatement } from './task-request';
import { futureWeekdayPattern } from './time-parser';

/**
 * One place that decides whether an input-window sentence goes to the schedule parser
 * (alarm / reminder / repeat / relative time) or to the timer parser. The renderer asks
 * the main process over IPC and the request baseline runner imports it directly, so the
 * two never drift apart (they did until 2026-10-26: 매일·평일 were missing from the runner).
 * Pure function: no Electron, DOM, or storage.
 */
const calendarCue = new RegExp([
  '알람', '알림', '리마인더', '알려\\s*(?:줘|주세요|줄래|주라)',
  '오늘', '내일', '모레', '오전', '오후', '아침', '새벽', '저녁', '밤', '점심',
  '매일', '평일', '주중', '주말', '매주', '매월', '매달', '마다',
  '\\d{4}-\\d{2}-\\d{2}', '\\d{1,2}:\\d{2}',
  // 28일, 11월 3일 — but not 3일마다 (handled as an unsupported repeat by the schedule parser anyway).
  '(?:^|\\s)(?:\\d{1,2}\\s*월\\s*)?\\d{1,2}\\s*일(?=\\s|$|에|은)',
  // 5분 뒤, 1시간 반 후, 30분 있다가
  '\\d{1,3}\\s*(?:시간|분)\\s*(?:반\\s*|\\d{1,2}\\s*분\\s*)?(?:뒤|후|있다가|이따)',
  // 4시에 회의, 여섯시 반
  '(?:\\d{1,2}|한|두|세|네|다섯|여섯|일곱|여덟|아홉|열|열한|열두)\\s*시(?=\\s|$|에|쯤|\\s*반|\\s*\\d)',
].join('|'));

/** 간식 먹어 / 먹자 / 먹을래? / 줘 … — a snack request for the baby (widened 2026-10-28 from 먹어·먹을래 only). */
// 2026-10-28 field item 27 (second round, "간식 먹고싶니"): any short sentence that starts with 간식 and names no time
// is a snack request; the exact verb form is not worth guessing against.
const snackCue = /^간식(?:\s*[가-힣?？!.~\s]{0,16})?$/;
export function isSnackRequest(input: unknown): boolean {
  if (typeof input !== 'string') return false;
  const text = input.trim();
  return snackCue.test(text) && !/타이머|알람|알림|리마인더|시\b|분\b/.test(text);
}
export type RequestRoute = 'timer' | 'calendar' | 'snack';
/** Where an input-window sentence goes once today/edit questions are ruled out. 타이머 always wins. */
export function routeRequest(input: unknown, child = false): RequestRoute {
  if (typeof input !== 'string') return 'timer';
  const text = input.trim();
  if (!text || /타이머/.test(text)) return 'timer';
  if (isSnackRequest(text)) return 'snack';
  return isCalendarRequest(text, child) ? 'calendar' : 'timer';
}
/** True when the sentence should be previewed as a schedule; 타이머 always wins. */
export function isCalendarRequest(input: unknown, child = false): boolean {
  if (typeof input !== 'string') return false;
  const text = input.trim();
  if (!text || /타이머/.test(text) || isCasualTodayStatement(text)) return false;
  return calendarCue.test(text) || (child && futureWeekdayPattern.test(text.replace(/[.!?？]+$/, '').trimEnd()));
}
