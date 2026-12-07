import type { AssistantPanelState, ItemKind } from './assistant-panel';

/** One line of the date summary, with page actions for schedules and tasks. */
export interface TodayLine {
  key: string;
  kind: ItemKind | 'task';
  title: string;
  /** Local wall-clock label such as 09:00, or 10/19 09:00 for an earlier day. */
  time: string;
  note: string;
  hasPage?: boolean;
  /** Present for task rows when the checklist is available, including an empty checklist. */
  checklist?: import('./task').TaskCheck[];
  appName?: string;
  bundleLinkCount?: number;
  /** Present on active alarm/reminder rows that can jump to the matching list article. */
  occurrenceKey?: string;
  /** Running/paused timer only; changes every second, so the card updates it in place. */
  remaining?: string;
}
/** Earliest of today's upcoming items and later re-reminders, e.g. 다음: 15:00 회의 · 45분 뒤 / 09:30 스트레칭 다시 알림 · 20분 뒤. */
export interface TodayNext {
  key: string;
  label: string;
  /** Changes over time; updated in place like a timer's remaining time. */
  left: string;
}
/** Which day(s) a question asked about; 오늘 is the default and the only scope with timers and answers still needed. */
export interface DayRange {
  start: number;
  end: number;
  scope: 'today' | 'day' | 'week';
  /** The word the user used, e.g. 오늘, 내일, 이번 주, 10월 28일. */
  word: string;
}
/** Card text only (D-066): the baby never speaks this summary. */
export interface TodaySummary {
  scope: DayRange['scope'];
  /** Card heading, e.g. 오늘 한눈에 보기 / 내일 한눈에 보기. */
  title: string;
  dateLabel: string;
  /** Group headings that carry the asked word: 내일 예정, 이번 주 한 일. */
  upcomingLabel: string;
  doneLabel: string;
  /** One-line answer when nothing is left, already counting finished items. */
  emptyText: string;
  /** Footer for a child's current-week lookup. */
  weeklyLine?: string;
  /** A failed schedule read in the current-week card. A later refresh can replace it. */
  weeklyReadError?: string;
  /** Answer still needed: due and unanswered, or waiting for a chosen re-reminder. */
  attention: TodayLine[];
  /** Alarms and reminders still ahead in the asked range. */
  upcoming: TodayLine[];
  /** Running or paused timers, whatever day they end. */
  timers: TodayLine[];
  /** Results the user marked done inside the asked range; cancelled items never appear. */
  done: TodayLine[];
  tasks?: TodayLine[];
  overdueTasks?: TodayLine[];
  taskError?: string;
  next: TodayNext | null;
  /** Nothing left to do in the asked range (finished items may still be listed). */
  empty: boolean;
}
/** One read for both the regular list and the open today card. */
export interface TodaySnapshot { state: AssistantPanelState; today: TodaySummary }
/** Input-window guidance text (not baby speech, D-066). */
export interface TodayHint { hint: string }
export interface TodayPanelAPI {
  /** A summary, a usage hint for a schedule question the baby cannot read yet, or null to keep the normal route. */
  ask(text: string): Promise<TodaySummary | TodayHint | null>;
  /** While the card is open the input window reads this instead of the plain list state. */
  read(): Promise<TodaySnapshot>;
  morningViewed(token: number): Promise<boolean>;
}
