import type { CalendarReply } from './apple-calendar';
import type { SystemDelivery } from './timer';

/** JavaScript weekday: 0 is Sunday. */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;
export function isWeekdaySelection(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && /^0?1?2?3?4?5?6?$/.exec(value)?.[0] === value;
}
export type ShortMonthPolicy = 'skip' | 'last-day';
export type RecurrencePattern =
  | { days: Weekday[] }
  | { dayOfMonth: number; shortMonth: ShortMonthPolicy | null };
/** A wall-clock repeat with no end date. The user stops it explicitly. */
export type RecurrenceRule = RecurrencePattern & {
  hour: number;
  minute: number;
  label: string;
};
export interface ScheduleDraft {
  id: string;
  kind: 'alarm' | 'reminder';
  content: string;
  dueAt: number;
  localDateTime: string;
  timeZone: string;
  utcOffsetMinutes: number;
  /** Present when the request repeats; `dueAt` is then the first occurrence. */
  recurrence?: RecurrenceRule;
}
export type RecurrenceRecord = RecurrenceRule & {
  id: string;
  kind: 'alarm' | 'reminder';
  content: string;
  timeZone: string;
  createdAt: number;
  status: 'active' | 'stopped';
};
export interface ScheduleRecord extends Omit<ScheduleDraft, 'recurrence'> {
  createdAt: number;
  status: 'pending' | 'due' | 'cancelled' | 'acknowledged';
  reason: 'on-time' | 'late' | 'recovered' | null;
  systemDelivery: SystemDelivery;
  appDisplayed: boolean;
  /** Set on an occurrence row that a repeat rule produced. */
  recurrence: { id: string; label: string } | null;
  hasPage?: true;
  appName?: string;
  bundleLinkCount?: number;
  repeatPageCount?: number;
}
type TimerDraft = { id: string; title: string; durationMs: number };
export type SchedulePreview = ({
  ok: true; draft: ScheduleDraft; message: string;
  /** The child filled 오전 9시 for a date-only request (D-091 ①); a new time goes between these two halves. */
  filledTime?: { before: string; after: string };
} | {
  ok: false;
  message: string;
  unrecognized?: true;
  /** A timer proposed by the on-device interpreter, awaiting the same confirmation button. */
  aiTimer?: TimerDraft;
  namedTimer?: TimerDraft;
  clarification?: { choices: { label: string; input: string }[] };
  /** The child asked 「몇 시에 끝나요?」 (D-091 ①); the next lone time answers it. */
  asksEndTime?: true;
  /** The registration needs an explicit short-month choice before a draft is created. */
  shortMonthDay?: number;
}) & {
  understoodText?: string;
  calendarExcluded?: true;
  calendarTarget?: string;
  /** The whole sentence read after an answer was joined to the waiting question. */
  joined?: string;
};
export interface ScheduleReply extends CalendarReply {
  ok: boolean;
  /** First monthly occurrence changed before confirmation. Show the replacement before saving. */
  renewedDraft?: ScheduleDraft;
}
export type RepeatTimeScope = 'once' | 'series';

function readRecurrencePattern(row: Record<string, unknown>): RecurrencePattern {
  const { days, day_of_month: day, short_month: policy } = row;
  if (day === null && policy === null && typeof days === 'string' && /^[0-6]{1,7}$/.test(days) &&
      new Set(days).size === days.length) return { days: [...days].map(Number) as Weekday[] };
  if (days === '' && typeof day === 'number' && Number.isInteger(day) && day >= 1 && day <= 31) {
    if (day <= 28 && policy === null) return { dayOfMonth: day, shortMonth: null };
    if (day >= 29 && (policy === 'skip' || policy === 'last-day')) return { dayOfMonth: day, shortMonth: policy };
  }
  throw new Error('SCHEDULE_STORAGE_INVALID');
}

/** Decode and validate a schedule format 3 recurrence without opening or changing the database. */
export function readStoredRecurrence(row: Record<string, unknown>): RecurrenceRecord {
  if (typeof row.id !== 'string' || !/^[\w-]{1,80}$/.test(row.id) || !['alarm','reminder'].includes(String(row.kind)) ||
      typeof row.content !== 'string' || row.content.length < 1 || row.content.length > 120 ||
      !Number.isInteger(row.hour) || Number(row.hour) < 0 || Number(row.hour) > 23 ||
      !Number.isInteger(row.minute) || Number(row.minute) < 0 || Number(row.minute) > 59 ||
      typeof row.label !== 'string' || !row.label || typeof row.time_zone !== 'string' || !row.time_zone ||
      !Number.isSafeInteger(row.created_at) || !['active','stopped'].includes(String(row.status)))
    throw new Error('SCHEDULE_STORAGE_INVALID');
  return { id: row.id, kind: row.kind as RecurrenceRecord['kind'], content: row.content,
    ...readRecurrencePattern(row), hour: Number(row.hour), minute: Number(row.minute), label: row.label,
    timeZone: row.time_zone, createdAt: Number(row.created_at), status: row.status as RecurrenceRecord['status'] };
}
