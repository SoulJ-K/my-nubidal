import assert from 'node:assert/strict';
import test from 'node:test';
import { joinEndTime, parseSchedule } from '../src/assistant/time-parser';
import { isCalendarRequest, isSnackRequest, routeRequest } from '../src/assistant/request-route';

function inZone(zone: string, work: () => void) {
  const previous = process.env.TZ; process.env.TZ = zone;
  try { work(); } finally { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; }
}
// 2026-10-16 10:00 KST, the request-baseline reference time (Friday).
const base = () => new Date(2026, 9, 16, 10, 0, 0, 0).getTime();
const ok = (input: string, now = base()) => {
  const result = parseSchedule('t', input, now);
  assert.equal(result.ok, true, `${input}: ${result.ok ? '' : result.message}`);
  if (!result.ok) throw new Error('unreachable');
  return result.draft;
};
const refused = (input: string, pattern: RegExp, now = base()) => {
  const result = parseSchedule('t', input, now);
  assert.equal(result.ok, false, input);
  if (!result.ok) assert.match(result.message, pattern, input);
  return result;
};

test('N분·N시간 뒤 becomes a one-time schedule from the request time, rounded up to the minute', () => inZone('Asia/Seoul', () => {
  const now = base() + 30_000; // 10:00:30
  const five = ok('5분뒤에 알람', now);
  assert.equal(five.kind, 'alarm'); assert.equal(five.content, '알람'); assert.equal(five.localDateTime, '2026-10-16 10:06');
  assert.equal(five.dueAt % 60_000, 0);
  const hour = ok('1시간 뒤 알려줘', now);
  assert.equal(hour.kind, 'alarm'); assert.equal(hour.localDateTime, '2026-10-16 11:01');
  const water = ok('물마시기 5분뒤 알려줘', now);
  assert.equal(water.kind, 'reminder'); assert.equal(water.content, '물마시기'); assert.equal(water.localDateTime, '2026-10-16 10:06');
  assert.equal(ok('1시간 반 후 빨래 널기 리마인더').localDateTime, '2026-10-16 11:30');
  assert.equal(ok('2시간 10분 뒤 약 리마인더').localDateTime, '2026-10-16 12:10');
  assert.equal(ok('30분 있다가 스트레칭 알려줘').content, '스트레칭');
  refused('0분 뒤 알람', /1분 이상/);
  refused('49시간 뒤 알람', /48시간/);
  refused('내일 5분 뒤 알람', /날짜는 함께/);
  refused('매일 5분 뒤 알람', /반복은 함께/);
  refused('5분 뒤 3시에 알람', /시각은 함께/);
  refused('3일 뒤 알람', /며칠 뒤/);
}));

test('a second date or clock is refused without consuming look-alike words in the title', () => inZone('Asia/Seoul', () => {
  refused('오늘 오후 5시 오후 여섯시에 화분 정리 알려줘', /한 번씩만/);
  refused('오늘 오후 5시 내일은 화분 정리 알려줘', /한 번씩만/);
  refused('5분 뒤 부산시 오후 여섯 시 일정 알려줘', /시각은 함께/);
  assert.equal(ok('오늘 오후 6시 부산시 행사 확인 알려줘').content, '부산시 행사 확인');
  assert.equal(ok('5분 뒤 부산시 행사 확인 알려줘').content, '부산시 행사 확인');
  const monthly = parseSchedule('monthly', '매달 25일 오후 여섯시 저녁 일곱시에 화분 정리 알려줘', base(), { child: true });
  assert.ok(!monthly.ok);
  assert.match(monthly.message, /한 번씩만/);
}));

test('a contextual request uses the requested alarm time, day and action', () => inZone('Asia/Seoul', () => {
  for (const [input, time, content] of [
    ['6시 반에 미팅 잡혔어. 20분에 알람해줘.', '2026-10-16 18:20', '6시 반에 미팅 잡혔어'],
    ['내일 17:30 공연이야. 15분에 리마인더 해줘', '2026-10-17 17:15', '내일 17:30 공연이야'],
    ['내일 오후 3시에 출발하는데 오후 2시에 신분증 챙기라고 알려줘', '2026-10-17 14:00', '신분증 챙기라고'],
    ['오늘은 외근이야. 내일 오전 8시에 서류 챙기라고 알려줘', '2026-10-17 08:00', '서류 챙기라고'],
    ['내일 오븐 쓸 거야. 20분 뒤에 반죽 확인 알려줘', '2026-10-16 10:20', '반죽 확인'],
    ['내일 오후 6시에는 약속. 모레 오후 5시에 택배 확인 알려줘', '2026-10-18 17:00', '택배 확인'],
    ['내일 오후 6시에 약속이 있어. 모레 오후 5시 장보기 일정 추가해줘', '2026-10-18 17:00', '장보기'],
  ]) {
    const preview = parseSchedule('context', input, base(), { child: true });
    assert.ok(preview.ok, `${input}: ${preview.message}`);
    assert.equal(preview.draft.localDateTime, time);
    assert.equal(preview.draft.content, content);
  }
  const ambiguous = parseSchedule('context', '내일 6시 반에 미팅 잡혔어. 20분에 알람해줘', base(), { child: true });
  assert.ok(!ambiguous.ok && ambiguous.clarification);
  assert.deepEqual(ambiguous.clarification.choices.map(choice => choice.label), ['오전 6:20', '오후 6:20']);
  const chosen = parseSchedule('context', ambiguous.clarification.choices[1].input, base(), { child: true });
  assert.ok(chosen.ok);
  assert.equal(chosen.draft.localDateTime, '2026-10-17 18:20');
  assert.match(chosen.draft.content, /미팅/);
  for (const input of [
    '이번 주말 오후 3시에 등산. 오전 8시에 알람해줘',
    '내일 오후 3시 회의. 모레에는 출장. 오전 8시 알람해줘',
    '내일 오후 4시 약속. 20분 전에 알람해줘',
    '오후 4시 회의. 오후 5시 알람해줘. 오후 8시 알람해줘',
    '오후 4시 회의. 80분에 알람해줘',
    '오후 5시, 오후 7시 알려줘',
  ]) assert.equal(parseSchedule('context', input, base(), { child: true }).ok, false, input);
  const ordinary = parseSchedule('ordinary', '오후 6시 20분에 정리 알람', base(), { child: true });
  assert.ok(ordinary.ok);
  assert.equal(ordinary.draft.localDateTime, '2026-10-16 18:20');
}));

test('a passed alarm minute cannot eliminate a still-upcoming morning event', () => inZone('Asia/Seoul', () => {
  const input = '6시 반에 미팅 잡혔어. 20분에 알람해줘.';
  const at = (hour: number, minute: number) => new Date(2026, 9, 16, hour, minute).getTime();
  const preview = (text: string, now: number) => parseSchedule('context', text, now, { child: true });
  const beforeAlarm = preview(input, at(6, 19));
  assert.ok(!beforeAlarm.ok && beforeAlarm.clarification);
  assert.deepEqual(beforeAlarm.clarification.choices.map(choice => choice.label), ['오전 6:20', '오후 6:20']);
  for (const minute of [20, 25]) {
    const afterAlarm = preview(input, at(6, minute));
    assert.ok(!afterAlarm.ok && afterAlarm.clarification);
    assert.match(afterAlarm.message, /오전 6:20.*이미 지났.*오후/);
    assert.deepEqual(afterAlarm.clarification.choices.map(choice => choice.label), ['오후 6:20']);
    const chosen = preview(afterAlarm.clarification.choices[0].input, at(6, minute));
    assert.ok(chosen.ok);
    assert.equal(chosen.draft.localDateTime, '2026-10-16 18:20');
  }
  const explicitMorning = preview(`오전 ${input}`, at(6, 25));
  assert.ok(!explicitMorning.ok);
  assert.match(explicitMorning.message, /이미 지난/);
  assert.equal(explicitMorning.clarification, undefined);
  const afterBothAlarms = preview(input, at(18, 25));
  assert.ok(!afterBothAlarms.ok);
  assert.match(afterBothAlarms.message, /이미 지난/);
  assert.equal(afterBothAlarms.clarification, undefined);
}));

test('refusing an alarm cannot become a registration or an AI fallback', () => inZone('Asia/Seoul', () => {
  const preview = (text: string) => parseSchedule('negative', text, base(), { child: true });
  for (const input of [
    '오후 5시 알람 하지 마',
    '내일 오후 6시에 미팅 잡혔어. 오후 5시 알람 하지 마',
    '내일 오후 6시에 미팅 잡혔어. 오후 5시 알람하지말아줘',
    '내일 오후 6시에 미팅 잡혔어. 오후 5시에 알림 보내지 마',
    '주말 오후 5시에는 알람 설정하지 마세요',
    '내일 오후 5시에는 알려 주지 말아 주세요',
  ]) {
    const result = preview(input);
    assert.ok(!result.ok, input);
    assert.match(result.message, /알림을 등록하지 않았어요/);
    assert.equal(result.clarification, undefined);
    assert.equal(result.unrecognized, undefined);
  }
  const reminder = preview('내일 오후 5시에 창문 닫지 말라고 알려줘');
  assert.ok(reminder.ok);
  assert.equal(reminder.draft.content, '창문 닫지 말라고');
}));

test('natural weekday and weekend requests retain their own recurrence days', () => inZone('Asia/Seoul', () => {
  for (const [input, days, first] of [
    ['매주 주중에만 오전 7시 운동 알람', [1, 2, 3, 4, 5], '2026-10-19 07:00'],
    ['매주 주말 오전 10시 장보기 일정 추가해 줘', [0, 6], '2026-10-17 10:00'],
    ['주말에만, 오전 10시 장보기 알려줘', [0, 6], '2026-10-17 10:00'],
    ['평일에는 저녁 약을 먹어야 해. 오후 7시에 알려줘', [1, 2, 3, 4, 5], '2026-10-16 19:00'],
    ['매주 월요일, 수요일과 금요일 오후 7시 운동 리마인더', [1, 3, 5], '2026-10-16 19:00'],
  ] as const) {
    assert.equal(routeRequest(input, true), 'calendar');
    const preview = parseSchedule('repeat', input, base(), { child: true });
    assert.ok(preview.ok, `${input}: ${preview.message}`);
    assert.deepEqual(preview.draft.recurrence && 'days' in preview.draft.recurrence && preview.draft.recurrence.days, days);
    assert.equal(preview.draft.localDateTime, first);
  }
  refused('매일 주말에만 오전 9시 약 알람', /반복 규칙은 하나만/);
  refused('주말 빼고 오전 9시 약 알람', /반복할 요일/);
}));

test('N일 and N월 N일 dates resolve to this month/year, rolling N일 forward once the day has passed', () => inZone('Asia/Seoul', () => {
  const swim = ok('28일 오전 9시 수영장 등록 알람');
  assert.equal(swim.localDateTime, '2026-10-28 09:00'); assert.equal(swim.content, '수영장 등록'); assert.equal(swim.kind, 'alarm');
  // The 14th has passed on the 16th, so 14일 means next month; a spoken 2시 then needs AM/PM.
  const hospital = parseSchedule('t', '14일 2시 병원 예약', base());
  assert.equal(hospital.ok, false);
  if (!hospital.ok) {
    assert.deepEqual(hospital.clarification?.choices.map(c => c.label), ['오전 2:00', '오후 2:00']);
    const pm = parseSchedule('t', hospital.clarification!.choices[1].input, base());
    assert.equal(pm.ok, true);
    if (pm.ok) { assert.equal(pm.draft.localDateTime, '2026-11-14 14:00'); assert.equal(pm.draft.content, '병원 예약'); assert.equal(pm.draft.kind, 'reminder'); }
  }
  assert.equal(ok('11월 3일 오후 2시 치과 리마인더').localDateTime, '2026-11-03 14:00');
  assert.equal(ok('모레 오전 8시 알람').localDateTime, '2026-10-18 08:00');
  assert.equal(ok('16일 오후 3시 알람').localDateTime, '2026-10-16 15:00', 'today by number stays today while the day is not over');
  refused('10월 3일 오후 2시 알람', /이미 지났/);
  refused('13월 3일 오후 2시 알람', /존재하는 날짜/);
  refused('31일 오전 9시 알람', /존재하지 않는/, new Date(2026, 10, 1, 9).getTime()); // November has no 31st
  refused('20일 서류 마감 알림', /^20일 몇 시인가요/);
  refused('내일 동생 생일 등록', /^내일 몇 시인가요/);
}));

test('아침·저녁·밤·새벽·점심 fix the half of the day like 오전·오후', () => inZone('Asia/Seoul', () => {
  assert.equal(ok('저녁 7시 약 알람').localDateTime, '2026-10-16 19:00');
  assert.equal(ok('내일 아침 7시 알람').localDateTime, '2026-10-17 07:00');
  assert.equal(ok('밤 11시 알람').localDateTime, '2026-10-16 23:00');
  assert.equal(ok('내일 새벽 5시 알람').localDateTime, '2026-10-17 05:00');
  assert.equal(ok('점심 12시 알람').localDateTime, '2026-10-16 12:00');
  const repeat = ok('매일 저녁 7시에 약 먹으라고 알려줘');
  assert.equal(repeat.recurrence?.label, '매일'); assert.equal(repeat.recurrence?.hour, 19); assert.equal(repeat.kind, 'reminder');
  assert.equal(repeat.content, '약 먹으라고');
  refused('저녁 13시 알람', /시각 범위/);
}));

test('a time plus a task without 알람/리마인더 is proposed as a reminder; 알려줘 alone is an alarm', () => inZone('Asia/Seoul', () => {
  const meeting = parseSchedule('t', '4시에 회의잡혔어', base());
  assert.equal(meeting.ok, true);
  if (meeting.ok) {
    assert.equal(meeting.draft.kind, 'reminder'); assert.equal(meeting.draft.content, '회의잡혔어');
    assert.equal(meeting.draft.localDateTime, '2026-10-16 16:00'); assert.match(meeting.message, /^리마인더로 알아들었어요/);
  }
  const dinner = refused('20일 친구랑 종로에서 저녁약속', /^20일 몇 시인가요/);
  assert.equal(dinner.clarification, undefined);
  assert.equal(ok('3시에 알려줘').localDateTime, '2026-10-16 15:00');
  assert.equal(ok('3시에 알려줘').kind, 'alarm');
  assert.equal(ok('내일 10:00 알려줘').kind, 'alarm');
  assert.equal(ok('내일 10:00 이메일 확인 알려줘').content, '이메일 확인');
  // Only time, nothing else: still ask which kind.
  refused('내일 오후 3시', /알람인지 리마인더인지/);
  refused('내일 오후 3시 리마인더', /무엇을 알려/);
}));

test('an already-passed implicit today offers tomorrow as one choice; explicit dates are not moved', () => inZone('Asia/Seoul', () => {
  const late = parseSchedule('t', '오전 8시에 동생한테 생일축하 메세지 보내기 알람', base());
  assert.equal(late.ok, false);
  if (!late.ok) {
    assert.match(late.message, /내일 같은 시각/);
    assert.deepEqual(late.clarification?.choices.map(c => c.label), ['내일 08:00']);
    const chosen = parseSchedule('t', late.clarification!.choices[0].input, base());
    assert.equal(chosen.ok, true);
    if (chosen.ok) { assert.equal(chosen.draft.localDateTime, '2026-10-17 08:00'); assert.equal(chosen.draft.content, '동생한테 생일축하 메세지 보내기'); }
  }
  const explicit = refused('오늘 오전 8시 알람', /이미 지난 시각/);
  assert.equal(explicit.clarification, undefined);
  refused('2026-10-16 08:00 알람', /이미 지난 시각/);
}));

test('phone delivery, until-acknowledged repeats and 주중 are answered clearly', () => inZone('Asia/Seoul', () => {
  refused('약먹는 알람 혹시 내가 노트북에서 못볼지도 모르니까 핸드폰 알람으로도 알려줘', /핸드폰으로 알리는 건 아직/);
  refused('주중 오후 1:15분에 점심시간 끝 알람 보내 핸드폰으로도 명시적으로 그만하라고 할 때까지 계속', /핸드폰/);
  refused('오후 1시 15분 점심 알람 그만하라고 할 때까지 계속', /확인할 때까지 계속/);
  refused('지금부터 4시간동안 회의야 알람 뜨지마 방해금지모드', /방해 금지는 아직/);
  refused('매달 11일 구독 갱신 알려줘', /매일·평일·주말·매주 요일 반복만/);
  const weekdays = ok('주중 오후 1:15 점심시간 끝 알람');
  assert.equal(weekdays.recurrence?.label, '평일'); assert.equal(weekdays.localDateTime, '2026-10-16 13:15');
}));

test('baby: a weekday or an unread day word is refused, never read as today (2026-10-29)', () => inZone('Asia/Seoul', () => {
  for (const input of ['화요일 오후 3시 회의 알람', '다음주 화요일 오후 3시 회의 알람', '다음 주 화요일 저녁 7시 반 엄마 전화 리마인더',
    '이번 주 금요일 오후 3시 회의 알람', '다음 화요일 오후 3시 회의 알람', '회의 월요일에 오후 2시 알려줘', '일요일 오전 10시 교회 알람',
    '오후 3시 화요일 회의 자료 리마인더', '월요일 회의 알려줘', '금요일날 오후 6시 회식 알람', '화욜 3시 회의 알람',
    '월요일부터 오전 9시 운동 알람', '월요일까지 오후 6시 보고서 제출 리마인더'])
    refused(input, /^요일로 말한 날은 아직 못 알아들어요\. 날짜로 적어 주세요/);
  assert.match(refused('화요일 오후 3시 회의 알람', /./).message, /「매주 화요일」/);
  for (const [input, word] of [['글피 오후 3시 회의 알람', '글피'], ['다음 주 오후 3시 회의 알람', '다음 주'], ['담주 오전 9시 약 알람', '담주'],
    ['이번 달 오후 3시 알람', '이번 달'], ['오후 3시 다음주 회의 알람', '다음주']] as const)
    refused(input, new RegExp(`^「${word}」처럼 말한 날은 아직 못 알아들어요`));
  for (const input of ['이번 주말 오후 3시 청소 알림', '다음주말 오후 3시 청소 알림', '다음 주말 오전 9시 청소 알림'])
    refused(input, /한 번뿐인 주말은 아직 못 알아들어요/);
  refused('다음 달 30일 오후 3시 회의 알람', /^「다음 달」처럼 달을 말로 한 날은 아직 못 알아들어요/);
  refused('담달 3일 오후 3시 회의 알람', /^「담달」처럼/);
  refused('이번 달 14일 오후 3시 회의 알람', /^이번 달 14일은 이미 지났어요.*예: 11월 14일/);
  assert.equal(ok('이번 달 30일 오후 3시 회의 알람').localDateTime, '2026-10-30 15:00');
  refused('금요일마다 오후 5시 주간 보고 리마인더', /^「금요일마다」는 아직 못 알아들어요\. 「매주 금요일」처럼 적어 주세요/);
  refused('월요일과 목요일마다 오전 7시 운동 리마인더', /「매주 월요일과 목요일」처럼/);
  refused('매주 금요일마다 오후 5시 보고 리마인더', /^「매주 금요일마다」는 아직/);
  // Where a date, a repeat or 몇 분 뒤 already says the day, a weekday or week word stays in the content as before.
  assert.deepEqual([ok('화요일 회의 준비 오늘 오후 3시 리마인더').localDateTime, ok('화요일 회의 준비 오늘 오후 3시 리마인더').content],
    ['2026-10-16 15:00', '화요일 회의 준비']);
  assert.equal(ok('다음 주 회의 준비 내일 오후 3시 리마인더').content, '다음 주 회의 준비');
  assert.equal(ok('11월 3일 화요일 오후 3시 회의 알람').localDateTime, '2026-11-03 15:00');
  assert.equal(ok('30분 뒤 화요일 회의 자료 알려줘').content, '화요일 회의 자료');
  assert.equal(ok('매주 금요일 오후 5시 주간 보고 리마인더').recurrence?.label, '매주 금');
  assert.equal(ok('주말 오전 9시 청소 알림').recurrence?.label, '주말');
  assert.equal(ok('평일마다 오전 9시 약 알람').recurrence?.label, '평일');
  refused('3일마다 9시 약 알람', /매일·평일·주말·매주 요일 반복만/);
  // Found by widening the inputs (2026-10-29): before, each of these landed on today with the day words in the content.
  for (const input of ['2주 뒤 화요일 3시 알람', '2주 뒤 오후 3시 회의 알람', '한 달 후 오전 9시 정기검진 알림', '일주일 뒤 오후 2시 반납 리마인더'])
    refused(input, /^몇 주·몇 달 뒤는 아직 못 알아들어요/);
  refused('월~금 오전 9시 약 알람', /^「월~금」 같은 요일 범위는 아직 못 알아들어요/);
  refused('토-일 오전 10시 청소 알림', /^「토-일」 같은 요일 범위/);
  assert.equal(ok('10일-12일 여행 준비 내일 오전 9시 리마인더').localDateTime, '2026-10-17 09:00', 'a date range is not a weekday range');
}));

test('snack phrases route to the snack request, never to the timer or schedule parser (2026-10-28 field item 27)', () => {
  for (const text of ['간식 먹어', '간식먹어', '간식 먹자', '간식 먹재', '간식 먹을래?', '간식 먹을까', '간식 줘', '간식 주세요', '간식 먹자고', '간식!', '간식', '간식 먹고 싶어', '간식 먹고싶니', '간식 먹을래애', '간식 어때?', '간식 먹여줘'])
    assert.equal(routeRequest(text), 'snack', text);
  for (const text of ['간식 3분 타이머', '간식 사러 가기 5분 뒤 알려줘', '내일 간식 알람', '간식 먹고 30분 뒤 알림', '간식'.repeat(12), 3, null])
    assert.notEqual(routeRequest(text), 'snack', String(text));
  assert.equal(isSnackRequest('간식 먹어'), true); assert.equal(routeRequest('라면 3분 타이머'), 'timer'); assert.equal(routeRequest('5분 뒤 알림'), 'calendar');
});

test('request routing sends relative, day-of-month, hour-only and 알려줘 sentences to the schedule parser', () => {
  for (const text of ['5분뒤에 알람', '1시간 뒤 알려줘', '물마시기 5분뒤 알려줘', '14일 2시 병원 예약', '20일 친구랑 저녁약속',
    '4시에 회의잡혔어', '매일 저녁 7시에 약 먹으라고 알려줘', '주중 오후 1:15 점심 알람', '내일 오전 7시 알람', '11월 3일 2시 치과'])
    assert.equal(isCalendarRequest(text), true, text);
  for (const text of ['라면 3분 타이머', '5분 타이머', '뭐해', '배고파', '간식 먹어', '오늘 뭐 있어?'.replace('오늘 ', '지금 '), '', 3])
    assert.equal(isCalendarRequest(text), false, String(text));
});

// D-091 ①: the child fills a date-only request with 오전 9시 and asks when an event ends; the baby keeps asking 몇 시인가요.
const child = { child: true };
const childOk = (input: string, now = base()) => {
  const result = parseSchedule('t', input, now, child);
  assert.equal(result.ok, true, `${input}: ${result.ok ? '' : result.message}`);
  if (!result.ok) throw new Error('unreachable');
  return result;
};
const childRefused = (input: string, pattern: RegExp, now = base()) => {
  const result = parseSchedule('t', input, now, child);
  assert.equal(result.ok, false, input);
  if (!result.ok) assert.match(result.message, pattern, input);
  return result;
};

test('baby: a date without a time and 「회의 끝나면」 still ask 몇 시인가요, with no draft (D-091 ①)', () => inZone('Asia/Seoul', () => {
  for (const [input, pattern] of [['20일 병원 알려줘', /^20일 몇 시인가요/], ['20일 보고서 마감 알림', /^20일 몇 시인가요/],
    ['내일 세미나 등록', /^내일 몇 시인가요/], ['회의 끝나면 알려줘', /^몇 시인가요/], ['내일 회의 끝나고 나서 메일 보내기 리마인더', /^내일 몇 시인가요/],
    ['오늘 병원 알려줘', /^몇 시인가요/]] as const) {
    const result = refused(input, pattern);
    assert.equal('asksEndTime' in result, false, input); assert.equal(result.clarification, undefined, input);
    assert.deepEqual(parseSchedule('t', input, base(), {}), result, `${input}: no options is the baby`);
  }
}));

test('child: a date without a time is filled with 오전 9시 on that day and says so', () => inZone('Asia/Seoul', () => {
  const hospital = childOk('20일 병원 알려줘');
  assert.equal(hospital.draft.localDateTime, '2026-10-20 09:00'); assert.equal(hospital.draft.content, '병원'); assert.equal(hospital.draft.kind, 'reminder');
  assert.match(hospital.message, /오전 9시로 채웠어요/); assert.match(hospital.message, /아직 저장하지 않았습니다/);
  assert.deepEqual(hospital.filledTime, { before: '20일', after: '병원 알려줘' });
  const deadline = childOk('20일 보고서 마감 알림');
  assert.equal(deadline.draft.content, '보고서 마감'); assert.equal(deadline.draft.localDateTime, '2026-10-20 09:00');
  const dinner = childOk('20일 친구랑 저녁약속');
  assert.equal(dinner.draft.content, '친구랑 저녁약속'); assert.match(dinner.message, /^리마인더로 알아들었어요/);
  assert.equal(childOk('내일 세미나 등록').draft.localDateTime, '2026-10-17 09:00');
  assert.equal(childOk('모레 세탁소 알려줘').draft.localDateTime, '2026-10-18 09:00');
  assert.equal(childOk('11월 3일 치과 리마인더').draft.localDateTime, '2026-11-03 09:00');
  assert.equal(childOk('2026-12-24 선물 포장 알람').draft.kind, 'alarm');
  assert.equal(childOk('병원 20일에 알려줘').draft.content, '병원');
  // Before 9 today, 오늘 is filled too; a spoken time is never touched.
  assert.equal(childOk('오늘 병원 알려줘', new Date(2026, 9, 16, 7).getTime()).draft.localDateTime, '2026-10-16 09:00');
  const spoken = childOk('20일 오후 3시 병원 알려줘');
  assert.equal(spoken.draft.localDateTime, '2026-10-20 15:00'); assert.equal(spoken.filledTime, undefined);
}));

test('child: a new time from the card re-reads the same sentence; a passed 9시 asks 몇 시인가요 as before', () => inZone('Asia/Seoul', () => {
  const { filledTime } = childOk('20일 병원 알려줘');
  const changed = childOk(`${filledTime!.before} 15:30 ${filledTime!.after}`);
  assert.equal(changed.draft.localDateTime, '2026-10-20 15:30'); assert.equal(changed.draft.content, '병원'); assert.equal(changed.filledTime, undefined);
  // 16일 is today (10:00): 9시 has passed. 오늘 after 9 likewise. Never moved to another day.
  childRefused('16일 병원 알려줘', /^16일 몇 시인가요/);
  childRefused('오늘 병원 알려줘', /^몇 시인가요/);
  childRefused('10월 3일 병원 알려줘', /이미 지났어요/);
  // No date and no time, a repeat without a time, or a relative time are unchanged.
  childRefused('병원 알려줘', /^몇 시인가요/);
  childRefused('매일 약 알려줘', /^몇 시인가요/);
  assert.equal(childOk('10분 뒤 물 알려줘').draft.localDateTime, '2026-10-16 10:10');
  childRefused('내일', /알람인지 리마인더인지/);
  // Widened inputs (2026-10-28): a spoken half of the day is never overruled by 오전 9시, and a question is not a request.
  childRefused('20일 오후 병원 알려줘', /^20일 몇 시인가요/);
  childRefused('20일 저녁 병원 알려줘', /^20일 몇 시인가요/);
  childRefused('20일 점심에 약속 알려줘', /^20일 몇 시인가요/);
  childRefused('20일 오전 병원 알려줘', /^20일 몇 시인가요/);
  childRefused('내일 날씨 어때?', /^내일 몇 시인가요/);
  childRefused('내일 비 와？', /^내일 몇 시인가요/);
  assert.equal(childOk('내일 병원 알려줄래?').draft.content, '병원');
  assert.equal(childOk('20일 친구랑 저녁약속').draft.localDateTime, '2026-10-20 09:00', 'a day-part word inside another word is not a time');
}));

test('child: 「끝나면」·「하고 나서」 ask 몇 시에 끝나요 and the lone answer is joined into the sentence', () => inZone('Asia/Seoul', () => {
  for (const input of ['회의 끝나면 알려줘', '회의 끝나고 나서 메일 보내기 리마인더', '발표 끝난 뒤에 알려줘', '수업 마치면 알려줘', '운동하고 나서 물 마시기 알려줘'])
    { const asked = childRefused(input, /^몇 시에 끝나요\?/); assert.equal(asked.ok === false && asked.asksEndTime, true, input); assert.match(asked.message, /실제로 끝났는지는 알 수 없어요/); }
  const dated = childRefused('20일 공연 끝나면 연락하기 알려줘', /^20일 몇 시에 끝나요/);
  assert.equal(dated.ok === false && dated.asksEndTime, true);
  // A time in the sentence already says when; nothing is asked.
  assert.equal(childOk('오후 4시 회의 끝나면 알려줘').draft.content, '회의 끝나면');
  // Joining: a lone time or a relative time, right after the date when there is one.
  assert.equal(joinEndTime('회의 끝나면 알려줘', '오후 4시'), '오후 4시 회의 끝나면 알려줘');
  assert.equal(joinEndTime('회의 끝나면 알려줘', '4시 반쯤 끝나요.'), '4시 반쯤 회의 끝나면 알려줘');
  assert.equal(joinEndTime('회의 끝나면 알려줘', '16:30'), '16:30 회의 끝나면 알려줘');
  assert.equal(joinEndTime('회의 끝나면 알려줘', '30분 뒤'), '30분 뒤 회의 끝나면 알려줘');
  assert.equal(joinEndTime('20일 공연 끝나면 연락하기 알려줘', '오후 9시'), '20일 오후 9시 공연 끝나면 연락하기 알려줘');
  for (const answer of ['내일 3시 알람', '라면 3분 타이머', '모르겠어', '', '오후', '4시 회의', 'x'.repeat(41), 3, null])
    assert.equal(joinEndTime('회의 끝나면 알려줘', answer), null, String(answer));
  const answered = childOk(joinEndTime('회의 끝나면 알려줘', '오후 4시')!);
  assert.equal(answered.draft.localDateTime, '2026-10-16 16:00'); assert.equal(answered.draft.content, '회의 끝나면'); assert.equal(answered.draft.kind, 'reminder');
  // A spoken 4시 still needs 오전·오후 when both are ahead; the choice keeps the joined sentence.
  const choice = parseSchedule('t', joinEndTime('회의 끝나면 알려줘', '11시')!, base(), child);
  assert.equal(choice.ok, false);
  if (!choice.ok) assert.deepEqual(choice.clarification?.choices.map(c => c.input), ['오전 11시 회의 끝나면 알려줘', '오후 11시 회의 끝나면 알려줘']);
  childRefused(joinEndTime('20일 공연 끝나면 알려줘', '30분 뒤')!, /날짜는 함께 쓸 수 없어요/);
}));

test('child: a weekday is the nearest such day, 이번 주·다음 주 count Monday-based weeks, and the card names the date (2026-10-29)', () => inZone('Asia/Seoul', () => {
  // base() is Friday 2026-10-16 10:00.
  const tuesday = childOk('화요일 오후 3시 회의 알람');
  assert.equal(tuesday.draft.localDateTime, '2026-10-20 15:00'); assert.equal(tuesday.draft.content, '회의'); assert.equal(tuesday.draft.kind, 'alarm');
  assert.match(tuesday.message, /^10월 20일\(화\)로 읽었어요\. 날짜·시각·내용을 확인한 뒤 등록해 주세요/);
  const call = childOk('다음 주 화요일 저녁 7시 반 엄마 전화 리마인더');
  assert.equal(call.draft.localDateTime, '2026-10-20 19:30'); assert.equal(call.draft.content, '엄마 전화');
  for (const [input, at] of [['금요일 오후 3시 회의 알람', '2026-10-16 15:00'], ['다음주 금요일 오후 3시 회의 알람', '2026-10-23 15:00'],
    ['담주 월요일 오전 9시 약 알람', '2026-10-19 09:00'], ['이번 주 일요일 오전 10시 교회 알람', '2026-10-18 10:00'],
    ['일요일 오전 10시 교회 알람', '2026-10-18 10:00'], ['다음 주 일요일 오전 10시 교회 알람', '2026-10-25 10:00'],
    ['회의 월요일에 오후 2시 알려줘', '2026-10-19 14:00'], ['금요일날 오후 6시 회식 알람', '2026-10-16 18:00']] as const)
    assert.equal(childOk(input).draft.localDateTime, at, input);
  // On Sunday 10-18, 다음 주 starts the next day and 이번 주 화요일 has passed.
  const sunday = new Date(2026, 9, 18, 10).getTime();
  assert.equal(childOk('다음 주 화요일 오후 3시 회의 알람', sunday).draft.localDateTime, '2026-10-20 15:00');
  childRefused('이번 주 화요일 오후 3시 회의 알람', /^이번 주 화요일은 이미 지났어요\. 다음 주라면 「다음 주 화요일」로/, sunday);
  for (const word of ['다음', '이번', '오는', '지난 주'])
    childRefused(`${word} 화요일 오후 3시 회의 알람`, new RegExp(`^「${word} 화요일」은 언제인지 헷갈려요`));
  childRefused('다음 주 오후 3시 회의 알람', /^「다음 주」처럼 말한 날은 아직 못 알아들어요/);
  childRefused('다음 주에 화요일 3시 회의 알람', /^「다음 주」처럼/);
  assert.equal(childOk('화욜 오후 3시 회의 알람').draft.localDateTime, '2026-10-20 15:00');
  // A weekday the reader cannot place (부터·까지, or a second one) is refused instead of being left in the content.
  childRefused('월요일부터 오전 9시 운동 알람', /^「월요일부터」처럼 말한 날은 아직 못 알아들어요/);
  childRefused('월요일까지 오후 6시 보고서 제출 리마인더', /^「월요일까지」처럼/);
  childRefused('화요일이나 수요일 오후 3시 회의 알람', /^「화요일이나」처럼/);
  childRefused('월~금 오전 9시 약 알람', /요일 범위는 아직/);
}));

test('child: 다다음 주 and N주 뒤 resolve within the target Monday-based week', () => inZone('Asia/Seoul', () => {
  for (const [input, now, stamp] of [
    ['다다음 주 화요일 책 반납', base(), '2026-10-27 09:00'],
    ['2주 뒤 금요일에 책 반납 알려 줘', base(), '2026-10-30 09:00'],
    ['다다음주 화욜 저녁 7시 반 악보 정리', new Date(2026, 9, 18, 23, 59).getTime(), '2026-10-27 19:30'],
    ['자료 정리 3주후엔월요일 오전 8시 알려줘', new Date(2026, 9, 19, 0, 1).getTime(), '2026-11-09 08:00'],
    ['1 주 뒤에 토요일 10:30 조각 맞추기', new Date(2026, 9, 31, 17).getTime(), '2026-11-07 10:30'],
    ['2주 후 일요일에는 초안 검토 알려줄래?', new Date(2026, 11, 27, 11).getTime(), '2027-01-10 09:00'],
    ['18:30 다다음 주에 화요일 견본 정리', new Date(2026, 11, 31, 9).getTime(), '2027-01-12 18:30'],
  ] as const) {
    assert.equal(routeRequest(input, true), 'calendar', input);
    assert.equal(childOk(input, now).draft.localDateTime, stamp, input);
  }
  const preview = childOk('2주 뒤 금요일에 책 반납 알려 줘');
  assert.equal(routeRequest('다다음 주 화요일 책 반납'), 'timer', 'baby routing stays unchanged');
  assert.match(preview.message, /^10월 30일\(금\).*오전 9시/);
  assert.equal(preview.draft.content, '책 반납');
  assert.equal(preview.draft.recurrence, undefined);
  assert.deepEqual(preview.filledTime, { before: '2주 뒤 금요일에', after: '책 반납 알려 줘' });
  const changed = childOk(`${preview.filledTime!.before} 15:30 ${preview.filledTime!.after}`);
  assert.equal(changed.draft.localDateTime, '2026-10-30 15:30');
  assert.match(changed.message, /^10월 30일\(금\)/);
  const asked = childRefused('다다음 주 화요일 오후 회의 알려줘', /^다다음 주 화요일 몇 시인가요/);
  assert.equal(asked.clarification, undefined);
  const spoken = childRefused('다다음 주 화요일 세 시 회의 알려줘', /^오전·오후 중/);
  assert.equal(childOk(spoken.clarification!.choices[1].input).draft.localDateTime, '2026-10-27 15:00');
  childRefused('다다음 주 화요일 세 시 오후 4시 회의 알려줘', /시각은 한 번만/);
}));

test('future weekdays reject ambiguous offsets, competing dates, repeats and lookups; babies still refuse', () => inZone('Asia/Seoul', () => {
  refused('다다음 주 화요일 책 반납 알려 줘', /^요일로 말한 날은/);
  refused('2주 뒤 금요일에 책 반납 알려 줘', /^몇 주·몇 달 뒤는/);
  for (const input of [
    '2주 뒤 오전 10시 자료 정리', '다다음 주 천 조각 정리 알려줘', '다다음 주말 오전 9시 정리 알려줘',
    '몇 주 뒤 금요일 정리 알려줘', '두 주 후 금요일 정리 알려줘', '2주 전 금요일 정리 알려줘',
    '2주쯤 뒤 금요일 정리 알려줘', '-2주 뒤 금요일 자료 정리', '1.5주 뒤 금요일 정리 알려줘',
    '２주 뒤 금요일 정리 알려줘', '한두 주 뒤 금요일 정리 알려줘',
    '2주 뒤 금요일부터 알려줘', '2주 뒤 금요일이나 토요일 정리 알려줘',
    '다다음 주 월요일 2주 뒤 금요일 자료 정리',
  ]) childRefused(input, /아직 못 알아들어요|하나만 적어 주세요/);
  childRefused('0주 뒤 금요일 정리 알려줘', /1 이상의 숫자/);
  childRefused('99999999999999999999주 뒤 금요일 정리 알려줘', /1 이상의 숫자/);
  childRefused('999999999주 뒤 금요일 정리 알려줘', /날짜 범위를 벗어났어요/);
  for (const prefix of ['- 2', '2 ~ 3', '2 또는 3'])
    childRefused(`${prefix}주 뒤 금요일 정리 알려줘`, /하나씩 적어 주세요/);
  for (const input of [
    '오늘 2주 뒤 금요일 자료 정리 알려줘', '12월 4일 다다음 주 금요일 정리 알려줘',
    '2주 뒤 금요일 5분 뒤 자료 정리 알려줘', '매일 다다음 주 금요일 오전 8시 정리 알려줘',
    '다다음 주 금요일마다 오전 8시 정리 알려줘',
  ]) childRefused(input, /함께 쓸 수 없어요|아직 못 알아들어요/);
  for (const input of ['다다음 주 화요일 일정', '2주 뒤 금요일엔 뭐 있어？', '2주 뒤 금요일 일정 알려 줘'])
    childRefused(input, /일정 질문만 알아들어요/);
}));

test('future weekdays preserve the selected day across time-zone changes and reject skipped dates', () => {
  inZone('America/New_York', () => {
    const now = new Date(2026, 2, 1, 10).getTime();
    childRefused('1주 뒤 일요일 02:30 견본 정리', /존재하지 않는 날짜·시각/, now);
    const existing = childOk('1주 뒤 일요일 09:00 견본 정리', now);
    assert.equal(existing.draft.localDateTime, '2026-03-08 09:00');
    assert.equal(existing.draft.utcOffsetMinutes, -240);
  });
  inZone('Pacific/Apia', () => {
    const now = new Date(2011, 11, 19, 10).getTime();
    childRefused('1주 뒤 금요일 09:00 견본 정리', /시간대 변경으로 그 날짜가 없어요/, now);
  });
});

test('child: a bare weekday that is today and already past offers next week as one choice; 이번 주 does not move', () => inZone('Asia/Seoul', () => {
  const passed = parseSchedule('t', '금요일 오전 9시 회의 알람', base(), child);
  assert.equal(passed.ok, false);
  if (!passed.ok) {
    assert.match(passed.message, /^오늘이 금요일인데 그 시각은 지났어요\. 다음 주 금요일로 할까요\?/);
    assert.deepEqual(passed.clarification?.choices, [{ label: '다음 주 금요일 09:00', input: '다음 주 금요일 오전 9시 회의 알람' }]);
    assert.equal(childOk(passed.clarification!.choices[0].input).draft.localDateTime, '2026-10-23 09:00');
  }
  const explicit = childRefused('이번 주 금요일 오전 9시 회의 알람', /이미 지난 시각/);
  assert.equal(explicit.clarification, undefined);
  // A spoken 3시 on a coming weekday still needs 오전·오후; the choice keeps the weekday.
  const spoken = parseSchedule('t', '화요일 3시 회의', base(), child);
  assert.equal(spoken.ok, false);
  if (!spoken.ok) assert.deepEqual(spoken.clarification?.choices.map(c => c.input), ['화요일 오전 3시 회의', '화요일 오후 3시 회의']);
}));

test('child: a weekday without a time is filled like a date, asks about a vague time, and takes an end-time answer', () => inZone('Asia/Seoul', () => {
  const filled = childOk('월요일 회의 알려줘');
  assert.equal(filled.draft.localDateTime, '2026-10-19 09:00'); assert.equal(filled.draft.content, '회의');
  assert.deepEqual(filled.filledTime, { before: '월요일', after: '회의 알려줘' });
  assert.match(filled.message, /^10월 19일\(월\)로 읽었어요\. 시각을 말하지 않아 그날 오전 9시로 채웠어요/);
  assert.equal(childOk(`${filled.filledTime!.before} 15:30 ${filled.filledTime!.after}`).draft.localDateTime, '2026-10-19 15:30');
  childRefused('월요일 오후 병원 알려줘', /^월요일 몇 시인가요/);
  childRefused('다음 주 월요일 오후 병원 알려줘', /^다음 주 월요일 몇 시인가요/);
  childRefused('금요일 병원 알려줘', /^금요일 몇 시인가요/, new Date(2026, 9, 16, 10).getTime());
  const ends = childRefused('화요일 회의 끝나면 알려줘', /^화요일 몇 시에 끝나요\?/);
  assert.equal(ends.ok === false && ends.asksEndTime, true);
  const answered = childOk(joinEndTime('화요일 회의 끝나면 알려줘', '오후 4시')!);
  assert.equal(answered.draft.localDateTime, '2026-10-20 16:00'); assert.equal(answered.draft.content, '회의 끝나면');
}));

test('child: X요일마다 is 매주 X요일; a weekday stays in the content where a date or 몇 분 뒤 says the day', () => inZone('Asia/Seoul', () => {
  const weekly = childOk('금요일마다 오후 5시 주간 보고 리마인더');
  assert.equal(weekly.draft.recurrence?.label, '매주 금'); assert.equal(weekly.draft.localDateTime, '2026-10-16 17:00'); assert.equal(weekly.draft.content, '주간 보고');
  assert.equal(childOk('매주 금요일마다 오후 5시 보고 리마인더').draft.recurrence?.label, '매주 금');
  assert.equal(childOk('월요일과 목요일마다 오전 7시 운동 리마인더').draft.recurrence?.label, '매주 월·목');
  childRefused('매일 금요일마다 오후 5시 보고 리마인더', /반복 규칙은 하나만/);
  childRefused('3일마다 9시 약 알람', /매일·평일·주말·매주 요일 반복만/);
  assert.equal(childOk('화요일 회의 준비 오늘 오후 3시 리마인더').draft.content, '화요일 회의 준비');
  assert.equal(childOk('11월 3일 화요일 오후 3시 회의 알람').draft.content, '화요일 회의');
  assert.equal(childOk('30분 뒤 화요일 회의 자료 알려줘').draft.localDateTime, '2026-10-16 10:30');
  // With no other day word, a weekday is the day even after the time; the card's date line makes that visible.
  const after = childOk('오후 3시 화요일 회의 자료 리마인더');
  assert.equal(after.draft.localDateTime, '2026-10-20 15:00'); assert.equal(after.draft.content, '회의 자료');
}));
