import { parseDayQuestion } from './today-summary';
import { taskDate } from '../shared/task';
export type TaskRequest = { text: string; date: string } | { error: string };
export const taskCue = /추가\s*(?:해\s*)?(?:줘요?|주세요|줄래요?)|할\s*일.*(?:등록|넣어)/;
const datePrefix = /^(오늘|내일|모레|\d{4}-\d{2}-\d{2}|(?:\d{1,2}\s*월\s*)?\d{1,2}\s*일)(?:에는|은|에)?\s+/;
const mixedTiming = /오늘|내일|모레|어제|그제|글피|이틀|사흘|나흘|일주일|다음날|(?:주|달|개월)\s*(?:뒤|후)|요일|매일|매주|매달|매월|마다|주말|평일|주중|이번\s*(?:주|달)|다음\s*(?:주|달)|\d{4}-\d{2}-\d{2}|\d\s*(?:월|일|시|분|초)|\d\s*:|오전|오후|아침|저녁|점심|새벽|밤|정오|자정|(?:한|두|세|네|다섯|여섯|일곱|여덟|아홉|열)\s*시|알려|알림|알람|리마인더|타이머|끝나면|고\s*나서/;
const todayStatement = /^(?:(?:나(?:는)?|저(?:는)?|제가|내가)\s+)?오늘(?:은|에|에는)?\s+(?:(?:나(?:는)?|저(?:는)?|제가|내가)\s+)?(.+)$/;
const obligation = /야\s*(?:해(?:요)?|합니다|돼(?:요)?|됩니다)$/;
const uncertain = /[?？,，;；]|(?:^|\s)(?:뭐|무엇|누가|네가|너(?:는|도)?|안|못|혹시|엄마가|아빠가|친구가|동생이|아이가)(?=\s|$)|까\s*말까|고민|모르겠|않아|아니야|다고|라면|겠|할지도/;

// Keep this first pass deliberately narrow. The replacement names the action on the confirmation card.
const actionEndings = [
  ['다녀와', '다녀오기'], ['돌아가', '돌아가기'], ['들어가', '들어가기'], ['들러', '들르기'],
  ['보내', '보내기'], ['만나', '만나기'],
  ['고쳐', '고치기'], ['챙겨', '챙기기'], ['받아', '받기'], ['먹어', '먹기'], ['읽어', '읽기'],
  ['써', '쓰기'], ['사', '사기'], ['가', '가기'], ['해', ''],
] as const;

function parseTodayObligation(input: string, now: number): TaskRequest | null {
  if (input.length > 200 || uncertain.test(input)) return null;
  const body = todayStatement.exec(input.trim().replace(/[.!~]+$/, '').trim())?.[1];
  if (!body || mixedTiming.test(body) || !obligation.test(body)) return null;
  const action = body.replace(obligation, '').trim();
  for (const [ending, label] of actionEndings) {
    if (!action.endsWith(ending)) continue;
    const detail = action.slice(0, -ending.length).trim();
    if (!detail || !/[가-힣a-z0-9]/i.test(detail) || /(?:어떻게|언제|어디|어느|누구)$/.test(detail)) return null;
    if (ending === '해' && /(?:행복|건강|조용|괜찮|충분|편안|따뜻)$/.test(detail)) return null;
    const text = label ? `${detail} ${label}` : detail.replace(/(?:을|를)$/, '');
    return [...text].length <= 120 ? { text, date: taskDate(now) } : null;
  }
  return null;
}

/** Clear conversation cues stop bare dates from becoming a guessed reminder. */
export function isCasualTodayStatement(input: string): boolean {
  const body = todayStatement.exec(input.trim().replace(/[.!~]+$/, '').trim())?.[1];
  if (!body || taskCue.test(input) || /알람|알림|리마인더|알려\s*(?:줘|주세요|줄래|주라)|타이머/.test(body)) return false;
  const conversationEnding = /(?:고민\s*(?:중(?:이야|이에요|입니다)?|돼(?:요)?|이야|이에요)?|까\s*말까|모르겠(?:어(?:요)?|다|습니다)|해야겠(?:다|네(?:요)?)|(?:다녀왔|갔|들렀|했|봤|먹었|읽었|썼|고쳤|챙겼|샀|보냈|끝냈|받았|만났|좋았|힘들었|바빴|피곤했)(?:어(?:요)?|다|습니다)|(?:좋|힘들|피곤하|바쁘)다|좋아(?:요)?|힘들어(?:요)?)[.!?？~]*$/;
  return conversationEnding.test(body);
}

/** Read an explicit date-only request or a clear first-person obligation for today. */
export function parseTaskRequest(input: unknown, now: number): TaskRequest | null {
  if (typeof input !== 'string') return null;
  if (!taskCue.test(input)) return parseTodayObligation(input, now);
  const error = (text: string) => ({ error: text });
  if (input.length > 200) return error('날짜와 할 일을 200자 안으로 적어 주세요.');
  const sentence = input.trim().replace(/[.!?？~]+$/, '').trim();
  const suffix = /\s*(?:추가\s*(?:해\s*)?(?:줘요?|주세요|줄래요?))$/.exec(sentence);
  if (!suffix) return error('날짜와 할 일을 이렇게 적어 주세요. 예: 오늘 세탁 추가해 줘');
  const body = sentence.slice(0,suffix.index).trim(), day = datePrefix.exec(body);
  if (!day) return error('할 일은 날짜를 먼저 적어 주세요. 예: 오늘 세탁 추가해 줘');
  const range = parseDayQuestion(`${day[1]} 할 일`, now);
  if (!range || taskDate(range.start) < taskDate(now)) return error('존재하는 오늘 이후 날짜를 적어 주세요. 지난 날짜로 등록하지 않았어요.');
  const text = body.slice(day[0].length).replace(/^할\s*일(?:로|에)?\s+/, '').trim().replace(/(?:을|를)$/, '').trim();
  // Never drop a second date, time, repetition or reminder instruction into a date-only row.
  if (mixedTiming.test(text))
    return error('날짜만 있는 할 일과 시각·반복·알림 요청이 섞여 있어요. 할 일은 「오늘 세탁 추가해 줘」, 알림은 「오늘 오후 3시 세탁 알려줘」처럼 나눠 주세요. 아직 저장하지 않았어요.');
  if (!text || [...text].length > 120) return error('할 일 내용을 1~120자로 적어 주세요.');
  return { text, date: taskDate(range.start) };
}
