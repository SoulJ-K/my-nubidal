export type CalendarProvider = 'icloud' | 'google';
export interface CalendarTarget {
  provider: CalendarProvider;
  id: string;
  sourceId: string;
  name: string;
  source: string;
}
export function isCalendarTarget(value: unknown): value is CalendarTarget {
  if (!value || typeof value !== 'object') return false;
  const target = value as Record<string, unknown>;
  return (target.provider === 'icloud' || target.provider === 'google') && ['id', 'sourceId', 'name', 'source'].every(key => {
    const entry = target[key];
    return typeof entry === 'string' && entry.length > 0 && entry.length <= 1024;
  });
}
export type CalendarEvent = { title: string } & (
  { kind: 'timed'; at: number; timeZone: string } | { kind: 'all-day'; date: string }
);
export interface ConfirmedCalendarTarget extends CalendarTarget { confirmedByUser: true }
export function isConfirmedCalendarTarget(value: unknown): value is ConfirmedCalendarTarget {
  return isCalendarTarget(value) && 'confirmedByUser' in value && value.confirmedByUser === true;
}
export type CalendarResult = 'saved' | 'retry' | 'uncertain' | 'permission' | 'missing' | 'unconfirmed' | 'authentication';
export const calendarNeedsSelection = '계정과 연결할 캘린더를 다시 골라 확인해 주세요.';
type CalendarLabel = Pick<CalendarTarget, 'name' | 'source'>;
export type CalendarState = {
  providers: CalendarProvider[];
  target: (CalendarLabel & { provider: CalendarProvider }) | null;
  pending: { key: string; targetName: string; event: CalendarEvent; uncertain: boolean }[];
};
export type CalendarChoice = { token: string; calendars: CalendarLabel[] } | { message: string };
export interface CalendarReply {
  message: string;
  calendarOffer?: string;
  calendarIssue?: boolean;
  calendarReconfirm?: true;
}
export interface AppleCalendarPanel {
  state(): Promise<CalendarState | null>;
  introduction(): Promise<boolean>;
  connect(provider: CalendarProvider): Promise<CalendarChoice>;
  select(token: string, index: number, confirmed: boolean): Promise<Pick<CalendarTarget, 'name' | 'provider'> | null>;
  doneChoosing(): Promise<void>;
  disconnect(): Promise<boolean>;
  answer(token: string, add: boolean): Promise<CalendarReply>;
  retry(key: string): Promise<CalendarReply>;
  forget(key: string): Promise<void>;
}
const clause = String.raw`캘린더는\s*필요\s*없(?:어요|습니다|어)`;
const separator = String.raw`[\s,.!?。！？;，；:：]`;
const leadingExclusion = new RegExp(`^${separator}*${clause}(?=$|${separator})${separator}*`);
const trailingExclusion = new RegExp(`(?:^|${separator})${clause}${separator}*$`);
const ambiguousExclusion = /캘린더(?:에도|에서|는|에|를|가)?(?:\s+[^,.!?。！？;，；]{0,50}?)?\s*(?:필요\s*없|빼|제외|넣지\s*말|추가\s*(?:안|하지\s*말)|넣을지|넣어도\s*될|추가할지|말까|모르겠|말아)/;
export function calendarDirective(input: string): { text: string; excluded: boolean } {
  const withoutLeading = input.replace(leadingExclusion, '');
  const trailing = trailingExclusion.exec(withoutLeading);
  const text = trailing
    ? withoutLeading.slice(0, trailing.index).replace(/[\s,.!?。！？;，；:：]+$/, '')
    : withoutLeading;
  return { text, excluded: text !== input || ambiguousExclusion.test(input) };
}
declare global { interface Window { appleCalendar: AppleCalendarPanel } }
