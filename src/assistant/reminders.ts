import { isWeekdaySelection, type RecurrenceRecord, type RepeatTimeScope, type ScheduleDraft, type SchedulePreview, type ScheduleRecord, type ScheduleReply, type ShortMonthPolicy, type Weekday } from '../shared/schedule';
import type { SystemDelivery } from '../shared/timer';
import { ScheduleRepository } from '../storage/schedule-repository';
import { describeDays, latestOccurrenceAtOrBefore, nextAfterOccurrence, occurrenceOnDay, type Occurrence } from './recurrence';
import { joinEndTime, parseSchedule } from './time-parser';
import { calendarDirective } from '../shared/apple-calendar';
import type { PageTarget } from '../shared/page-link';
import { linksFromSnapshot } from '../shared/bundle-links';
import type { RepeatPreview } from '../shared/assistant-panel';

const REPEAT_PAGE_WINDOW_MS = 60_000;

/** OS integration supplies this separately; requesting delivery never implies visibility. */
export type NotifySchedule = (item: ScheduleRecord, report: (state: SystemDelivery) => void) => void;
export interface ReminderOptions {
  openRepeatPage?: (url: string) => Promise<void>;
  /** Called once per rule when a restart found more than one missed occurrence; only the latest is announced. */
  onSkippedOccurrences?: (recurrenceId: string, skipped: number) => void;
  /** True after the child scene: the parser fills or asks for a missing time (D-091 ①). */
  child?: () => boolean;
}
type RepeatOccurrenceRequest = { id: string; kind: ScheduleRecord['kind']; dueAt: number };
export type RepeatTimeRequest = RepeatOccurrenceRequest & { clock: string; scope: RepeatTimeScope };
type RepeatWeeklyRequest = RepeatOccurrenceRequest & { days: string; clock: string };
type RepeatTimePlan = { request: RepeatTimeRequest; before: string; rule: RecurrenceRecord; to: Occurrence };
type RepeatWeeklyPlan = {
  request: RepeatWeeklyRequest; rule: RecurrenceRecord & { days: Weekday[] };
  updated: { days: Weekday[]; label: string; hour: number; minute: number }; to: Occurrence; occurrenceId: string;
};
const dateOf = (row: Occurrence) => row.localDateTime.slice(0, 10);
const ruleClock = (rule: RecurrenceRecord) => `${pad(rule.hour)}:${pad(rule.minute)}`;
const wasSkipped = (row: ScheduleRecord) => row.status === 'cancelled' && row.reason === null;
function skippedRepeatDates(records: readonly ScheduleRecord[]) {
  const datesByRule = new Map<string, Set<string>>();
  for (const row of records) {
    if (!row.recurrence || !wasSkipped(row)) continue;
    const dates = datesByRule.get(row.recurrence.id) ?? new Set<string>();
    dates.add(dateOf(row));
    datesByRule.set(row.recurrence.id, dates);
  }
  return datesByRule;
}
type RepeatTimeFailure = { ok: false; message: string; repeatTimeStale?: true };
export const repeatTimeStale = { ok: false, repeatTimeStale: true, message: '회차가 바뀌었거나 시간이 지났어요. 목록에서 다시 열어 주세요.' } as const;

export class ReminderService {
  private draft?: ScheduleDraft;
  private hasFilledTime = false;
  private shortMonthQuestion?: { id: string; input: string };
  // The repository retains each row's recurrence object while its snapshot is unchanged.
  private repeatPreviewCache = new WeakMap<NonNullable<ScheduleRecord['recurrence']>, { rule: RecurrenceRecord; preview: RepeatPreview }>();
  private calendarExcluded = false;
  /** The child's 「몇 시에 끝나요?」 sentence; typing keeps it, the next preview or closing the input ends it. */
  private endQuestion?: { text: string; excluded: boolean };
  private disposed = false;
  constructor(private store: ScheduleRepository, private now: () => number,
    private notify: NotifySchedule | undefined, private changed: () => void, private options: ReminderOptions = {}) {
    const wall = now();
    for (const row of store.all()) {
      if (row.systemDelivery === 'requested') store.delivery(row.id, 'unknown');
    }
    // A repeat whose pending occurrence was missed announces only the latest missed time (one notice),
    // then continues from the next future occurrence. One-time rows recover as before.
    const skippedByRule = skippedRepeatDates(store.all());
    for (const rule of store.recurrences()) if (rule.status === 'active') {
      const pending = this.pendingOccurrence(rule.id);
      if (pending && pending.dueAt <= wall) {
        const skippedDates = 'days' in rule ? skippedByRule.get(rule.id) : undefined;
        const latest = latestOccurrenceAtOrBefore(rule, wall, skippedDates);
        if (latest && dateOf(latest) > dateOf(pending) && latest.dueAt > pending.dueAt) {
          const skipped = 1 + this.countBetween(rule, pending, latest.dueAt, skippedDates);
          store.reschedule(pending.id, latest);
          if (skipped > 0) this.options.onSkippedOccurrences?.(rule.id, skipped);
        }
      }
    }
    for (const row of store.all()) if (row.status === 'pending' && row.dueAt <= wall) store.due(row.id, 'recovered', row.dueAt);
    for (const rule of store.recurrences()) if (rule.status === 'active') this.ensureNext(rule, wall);
  }
  private countBetween(rule: RecurrenceRecord, from: Occurrence, toExclusive: number, skippedDates?: ReadonlySet<string>): number {
    let count = 0, cursor = from.dueAt;
    for (;;) {
      const next = nextAfterOccurrence(rule, cursor === from.dueAt ? from : undefined, cursor, skippedDates);
      if (!next || next.dueAt >= toExclusive) return count;
      if (dateOf(next) !== dateOf(from)) count++;
      cursor = next.dueAt;
    }
  }
  private pendingOccurrence(recurrenceId: string): ScheduleRecord | undefined {
    return this.store.all().find(row => row.recurrence?.id === recurrenceId && row.status === 'pending');
  }
  /** Keep one pending occurrence per active rule. A skipped weekday excludes its own date only. */
  private ensureNext(rule: RecurrenceRecord, afterMs: number): void {
    if (rule.status !== 'active' || this.pendingOccurrence(rule.id)) return;
    const history = this.store.all().filter(row => row.recurrence?.id === rule.id);
    const weekly = 'days' in rule;
    const skippedDates = weekly ? skippedRepeatDates(history).get(rule.id) : undefined;
    const latest = history.reverse().find(row => !weekly || !wasSkipped(row));
    const next = nextAfterOccurrence(rule, latest, afterMs, skippedDates);
    if (!next) return;
    const createdAt = Math.trunc(Math.min(this.now(), afterMs));
    this.store.insert({ id: occurrenceId(rule.id, next), kind: rule.kind, content: rule.content, dueAt: next.dueAt,
      localDateTime: next.localDateTime, timeZone: rule.timeZone, utcOffsetMinutes: next.utcOffsetMinutes }, createdAt, rule.id);
  }
  oneTimeRecord(id: string): ScheduleRecord | undefined { return this.store.oneTime(id); }
  records(): ScheduleRecord[] { return this.store.all(); }
  revision(): string { return this.store.revision(); }
  views(): ScheduleRecord[] { return this.store.all().filter(row => row.status === 'pending' || row.status === 'due'); }
  recurrences(): RecurrenceRecord[] { return this.store.recurrences(); }
  isChild(): boolean { return this.options.child?.() === true; }
  repeatPreviews(pending: readonly ScheduleRecord[], records: readonly ScheduleRecord[]): ReadonlyMap<string, RepeatPreview> {
    const previews = new Map<string, RepeatPreview>();
    if (!pending.length) return previews;
    const timeZone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
    let rules: Map<string, RecurrenceRecord> | undefined;
    try { rules = new Map(this.recurrences().map(rule => [rule.id, rule])); }
    catch { /* The saved first occurrence is still available. */ }
    let existingIds: Set<string> | undefined;
    let skippedByRule: ReturnType<typeof skippedRepeatDates> | undefined;
    for (const row of pending) {
      if (!row.recurrence || row.status !== 'pending') continue;
      const rule = rules?.get(row.recurrence.id);
      const cached = this.repeatPreviewCache.get(row.recurrence);
      if (cached && cached.rule === rule && cached.preview.timeZone === timeZone) {
        previews.set(row.id, cached.preview);
        continue;
      }
      const dates = [row.dueAt];
      const preview: RepeatPreview = { timeZone, dates };
      if (rule?.status === 'active') {
        try {
          let occurrence: Occurrence = row;
          const ids = existingIds ??= new Set(records.map(record => record.id));
          const skippedDates = 'days' in rule ? (skippedByRule ??= skippedRepeatDates(records)).get(rule.id) : undefined;
          while (dates.length < 3) {
            const next = nextAfterOccurrence(rule, occurrence, occurrence.dueAt, skippedDates);
            // A large move west can revisit an occurrence ID already used by history.
            if (!next || ids.has(occurrenceId(rule.id, next))) break;
            dates.push(next.dueAt);
            occurrence = next;
          }
          if ('days' in rule && timeZone === rule.timeZone && -new Date(row.dueAt).getTimezoneOffset() === row.utcOffsetMinutes)
            preview.weekly = { days: rule.days, clock: ruleClock(rule) };
          this.repeatPreviewCache.set(row.recurrence, { rule, preview });
        } catch { /* Keep dates already available for this item and continue with the other rules. */ }
      }
      previews.set(row.id, preview);
    }
    return previews;
  }
  pageItem(target: PageTarget) {
    const row = this.store.all().find(row => row.id === target.id && row.kind === target.kind && row.status !== 'cancelled');
    if (!row) return null;
    const snapshot = { url: this.store.pageUrl(row), appLink: this.store.appLink(row), bundle: this.store.bundle(row) };
    const rule = row.recurrence && this.store.recurrences().find(entry => entry.id === row.recurrence!.id);
    const autoOpen = rule ? this.store.autoOpenPages(rule.id) : undefined;
    const linkScope = rule ? [rule.id, rule.status, rule.hour, rule.minute, row.dueAt, autoOpen] : null;
    return { title: row.content, repeated: row.recurrence !== null, linkScope, ...snapshot,
      autoOpen,
      setAutoOpen: (enabled: boolean) => {
        if (!rule || rule.status !== 'active') return false;
        this.store.setAutoOpenPages(rule.id, enabled);
        return true;
      },
      save: (url: string | null, enabled?: boolean) => this.store.setPageUrl(row, url, enabled),
      saveApp: (next: string | null) => this.store.setAppLink(row, next, snapshot.appLink),
      saveBundle: (next: string | null) => this.store.setBundle(row, next, snapshot) };
  }
  pendingCalendarDraft(id: string) {
    return this.draft?.id === id && !this.draft.recurrence && !this.calendarExcluded ? this.draft : undefined;
  }
  preview(id: unknown, input: unknown): SchedulePreview {
    return this.readPreview(id, input);
  }
  chooseShortMonth(id: string, policy: unknown): SchedulePreview {
    const question = this.shortMonthQuestion;
    if (!question || question.id !== id || (policy !== 'skip' && policy !== 'last-day'))
      return { ok: false, message: '먼저 월간 반복 알림을 다시 입력해 주세요.' };
    return this.readPreview(id, question.input, policy);
  }
  private readPreview(id: unknown, input: unknown, shortMonth?: ShortMonthPolicy): SchedulePreview {
    this.discard();
    const question = this.endQuestion;
    this.forgetQuestion();
    if (typeof id !== 'string' || !/^[\w-]{1,80}$/.test(id)) return { ok: false, message: '새 입력으로 다시 확인해 주세요.' };
    if (this.store.all().some(row => row.id === id) || this.store.recurrences().some(rule => rule.id === id))
      return { ok: false, message: '이미 처리한 요청입니다. 목록을 확인하거나 새 입력으로 요청해 주세요.' };
    const child = this.isChild();
    if (typeof input !== 'string' || input.length > 500) return parseSchedule(id, input, this.now(), { child });
    const directive = calendarDirective(input.trim());
    const joined = child && question ? joinEndTime(question.text, directive.text) : null;
    const excluded = directive.excluded || Boolean(joined && question?.excluded);
    const reply = parseSchedule(id, joined ?? directive.text, this.now(), { child, shortMonth });
    if (reply.ok) {
      this.draft = { ...reply.draft };
      this.hasFilledTime = Boolean(reply.filledTime);
      this.calendarExcluded = excluded;
    } else if (reply.shortMonthDay !== undefined) {
      this.shortMonthQuestion = { id, input };
    } else if (reply.asksEndTime) {
      this.endQuestion = { text: directive.text.trim().replace(/[.!?]+$/, '').trim(), excluded };
    }
    const restore = (text: string) => excluded ? `${text} 캘린더는 필요 없어` : text;
    if (!reply.ok && reply.clarification && excluded) {
      reply.clarification.choices = reply.clarification.choices.map(choice => ({ ...choice, input: restore(choice.input) }));
    } else if (reply.ok && reply.filledTime && excluded) {
      reply.filledTime = { ...reply.filledTime, after: restore(reply.filledTime.after).trim() };
    }
    return { ...reply, ...(joined ? { joined: restore(joined) } : {}), ...(excluded ? { calendarExcluded: true } : {}) };
  }
  forgetQuestion(): void { this.endQuestion = undefined; }
  setConfirmationTime(id: string, clock: unknown): ScheduleReply | undefined {
    if (typeof clock !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(clock))
      return { ok: false, message: '시와 분을 모두 입력해 주세요.' };
    const draft = this.draft;
    // A retry after a successful write goes through confirm's existing-record check.
    if (!draft || draft.id !== id) return;
    if (!this.hasFilledTime) return { ok: false, message: '먼저 날짜·시각·내용을 다시 확인해 주세요.' };
    if (draft.localDateTime.slice(11) === clock) return;
    if (Intl.DateTimeFormat().resolvedOptions().timeZone !== draft.timeZone)
      return { ok: false, message: '기기 시간대가 바뀌었어요. 날짜와 시각을 다시 확인해 주세요.' };
    const [hour, minute] = clock.split(':').map(Number);
    const target = occurrenceOnDay(new Date(draft.dueAt), hour, minute);
    if (!target) return { ok: false, message: '이 날짜에는 해당 시각이 없거나 두 번 있어요. 다른 시각을 입력해 주세요.' };
    if (target.dueAt <= this.now()) return { ok: false, message: '이 날짜에 아직 지나지 않은 시각을 입력해 주세요.' };
    this.draft = { ...draft, ...target };
  }
  confirm(id: string): ScheduleReply {
    const existing = this.store.all().find(row => row.id === id) ?? this.store.recurrences().find(rule => rule.id === id);
    if (existing) {
      const live = 'hour' in existing ? existing.status === 'active' : existing.status === 'pending' || existing.status === 'due';
      return { ok: live, message: live ? '이미 저장된 알림입니다. 목록에서 확인해 주세요.' : '이미 취소하거나 확인한 요청입니다.' };
    }
    if (!this.draft || this.draft.id !== id) return { ok: false, message: '먼저 날짜·시각·내용을 확인해 주세요.' };
    const now = Math.trunc(this.now());
    const { recurrence, ...first } = this.draft;
    if (recurrence) {
      const expired = first.dueAt <= now;
      const monthly = 'dayOfMonth' in recurrence;
      const next = expired ? nextAfterOccurrence(recurrence, monthly ? first : undefined, now) : first;
      if (!next) { this.discard(); return { ok: false, message: '다음 회차의 시각을 찾지 못했습니다. 다시 입력해 주세요.' }; }
      if (expired && monthly) {
        const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
        const renewedDraft = { ...first, ...next, recurrence, timeZone };
        this.draft = renewedDraft;
        return { ok: false, renewedDraft,
          message: `확인하는 동안 첫 회차가 지났어요. ${next.localDateTime}부터 알릴게요. 바뀐 날짜를 확인한 뒤 등록해 주세요.` };
      }
      const rule: RecurrenceRecord = { ...recurrence, id, kind: first.kind, content: first.content, timeZone: first.timeZone, createdAt: now, status: 'active' };
      this.store.transaction(() => {
        this.store.insertRecurrence(rule);
        this.store.insert({ id: occurrenceId(id, next), kind: rule.kind, content: rule.content, dueAt: next.dueAt,
          localDateTime: next.localDateTime, timeZone: rule.timeZone, utcOffsetMinutes: next.utcOffsetMinutes }, now, id);
      });
      this.discard(); this.changed();
      return { ok: true, message: `${rule.label} ${pad(rule.hour)}:${pad(rule.minute)} 알림을 저장했습니다. 다음 회차는 ${next.localDateTime}입니다.` };
    }
    if (first.dueAt <= now) { this.discard(); return { ok: false, message: '확인하는 동안 시각이 지났습니다. 미래 시각으로 다시 입력해 주세요.' }; }
    this.store.insert(first, now); // Confirmation only succeeds after the durable write.
    this.discard(); this.changed();
    return { ok: true, message: '알림을 저장했습니다. 입력창을 닫아도 앱 실행 중에는 계속됩니다.' };
  }
  discard(): void { this.draft = undefined; this.hasFilledTime = false; this.shortMonthQuestion = undefined; this.calendarExcluded = false; }
  previewRepeatTime(request: RepeatTimeRequest): { ok: true; message: string; plan: RepeatTimePlan } | RepeatTimeFailure {
    if (!this.isChild()) return { ok: false, message: '어린이가 된 뒤에 반복 알림 시각을 바꿀 수 있어요.' };
    const row = this.pendingOccurrenceForEdit(request);
    if (!row?.recurrence) return repeatTimeStale;
    const rule = this.store.recurrences().find(rule => rule.id === row.recurrence!.id && rule.status === 'active');
    if (!rule) return repeatTimeStale;
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(request.clock)) return { ok: false, message: '새 시각을 24시간 형식으로 입력해 주세요. 예: 18:30' };
    const day = new Date(row.dueAt);
    if (new Intl.DateTimeFormat().resolvedOptions().timeZone !== rule.timeZone ||
        -day.getTimezoneOffset() !== row.utcOffsetMinutes)
      return { ok: false, message: '반복을 등록할 때의 시간대에서 다시 시도해 주세요.' };
    const [hour, minute] = request.clock.split(':').map(Number);
    const to = occurrenceOnDay(day, hour, minute);
    if (!to) return { ok: false, message: '이 날짜에는 해당 시각이 없거나 두 번 있어요. 다른 시각을 입력해 주세요.' };
    if (to.dueAt <= Math.max(this.now(), row.createdAt))
      return { ok: false, message: '이 날짜에 아직 지나지 않은 시각을 입력해 주세요.' };
    const fromClock = ruleClock(rule);
    if (to.dueAt === row.dueAt && (request.scope === 'once' || fromClock === request.clock))
      return { ok: false, message: '이미 같은 시각이에요. 다른 시각을 입력해 주세요.' };
    const summary = request.scope === 'series' && fromClock !== request.clock
      ? `이후 반복도 ${rule.label} ${fromClock} → ${request.clock}으로 바뀌어요.`
      : `이후 반복은 ${rule.label} ${fromClock} 그대로예요.`;
    return { ok: true, message: `${dateOf(row)} · ${row.localDateTime.slice(11)} → ${request.clock}\n${summary}`,
      plan: { request, before: row.localDateTime, rule, to } };
  }
  private pendingOccurrenceForEdit(request: RepeatOccurrenceRequest): ScheduleRecord | undefined {
    const now = this.now();
    return this.store.all().find(row => row.id === request.id && row.kind === request.kind &&
      row.status === 'pending' && row.dueAt === request.dueAt && row.dueAt > now);
  }
  changeRepeatTime(plan: RepeatTimePlan): ScheduleReply & { repeatTimeStale?: true } {
    const reply = this.store.transaction(() => {
      const current = this.previewRepeatTime(plan.request);
      if (!current.ok || current.plan.before !== plan.before || current.plan.to.dueAt !== plan.to.dueAt ||
          current.plan.rule.id !== plan.rule.id || current.plan.rule.label !== plan.rule.label ||
          current.plan.rule.hour !== plan.rule.hour || current.plan.rule.minute !== plan.rule.minute)
        return repeatTimeStale;
      if (!this.store.reschedule(plan.request.id, plan.to)) return repeatTimeStale;
      if (plan.request.scope === 'series' && ruleClock(plan.rule) !== plan.request.clock) {
        const [hour, minute] = plan.request.clock.split(':').map(Number);
        if (!this.store.changeRecurrenceTime(plan.rule.id, hour, minute)) throw new Error('REPEAT_TIME_CHANGE_FAILED');
      }
      const scope = plan.request.scope === 'once' ? '이번 회차만' : '이번부터 계속';
      return { ok: true, message: `${plan.rule.content} · ${scope} ${plan.to.localDateTime.slice(11)}으로 바꿨어요.` };
    });
    if (reply.ok) this.changed();
    return reply;
  }

  previewRepeatWeekly(request: RepeatWeeklyRequest): { ok: true; message: string; plan: RepeatWeeklyPlan } | RepeatTimeFailure {
    if (!this.isChild()) return { ok: false, message: '어린이가 된 뒤에 반복 알림을 바꿀 수 있어요.' };
    if (!isWeekdaySelection(request.days)) return { ok: false, message: '반복할 요일을 하나 이상 골라 주세요.' };
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(request.clock))
      return { ok: false, message: '새 시각을 24시간 형식으로 입력해 주세요. 예: 18:30' };
    const row = this.pendingOccurrenceForEdit(request);
    if (!row?.recurrence) return repeatTimeStale;
    const rule = this.store.recurrences().find(entry => entry.id === row.recurrence!.id && entry.status === 'active');
    if (!rule) return repeatTimeStale;
    if (!('days' in rule)) return { ok: false, message: '매달 같은 날짜에 반복하는 알림이에요. 요일 변경은 주간 반복에 사용할 수 있어요.' };
    const sameClock = ruleClock(rule) === request.clock;
    if ([...rule.days].sort().join('') === request.days && sameClock)
      return { ok: false, message: '이미 같은 요일과 시각에 반복하고 있어요.' };
    const day = new Date(row.dueAt);
    if (new Intl.DateTimeFormat().resolvedOptions().timeZone !== rule.timeZone || -day.getTimezoneOffset() !== row.utcOffsetMinutes)
      return { ok: false, message: '반복을 등록할 때의 시간대에서 다시 시도해 주세요.' };

    const days = [...request.days].map(Number) as Weekday[];
    const [hour, minute] = request.clock.split(':').map(Number);
    const updated = { days, label: describeDays(days), hour, minute };
    const otherRows = this.store.all().filter(record => record.id !== row.id);
    const latest = otherRows.reverse().find(record => record.recurrence?.id === rule.id && !wasSkipped(record));
    const skippedDates = skippedRepeatDates(otherRows).get(rule.id);
    const usedIds = new Set(otherRows.map(record => record.id));
    let to = nextAfterOccurrence(updated, latest, this.now(), skippedDates);
    while (to && usedIds.has(occurrenceId(rule.id, to))) to = nextAfterOccurrence(updated, undefined, to.dueAt, skippedDates);
    // A day-only edit can keep a one-off time if its day is still the first eligible day.
    if (sameClock && days.includes(day.getDay() as Weekday) && !skippedDates?.has(dateOf(row)) &&
        (!latest || row.dueAt > latest.dueAt && dateOf(row) > dateOf(latest)) &&
        (!to || dateOf(row) <= dateOf(to))) to = row;
    if (!to) return { ok: false, message: '다음 회차를 찾지 못했어요. 시간대를 확인해 주세요.' };
    const nextId = dateOf(row) === dateOf(to) ? row.id : occurrenceId(rule.id, to);
    return { ok: true,
      message: `${rule.label} ${ruleClock(rule)} → ${updated.label} ${request.clock}\n다음 회차 ${to.localDateTime}`,
      plan: { request, rule, updated, to, occurrenceId: nextId } };
  }
  changeRepeatWeekly(plan: RepeatWeeklyPlan): ScheduleReply & { repeatTimeStale?: true; repeatOccurrenceId?: string } {
    const reply = this.store.transaction(() => {
      const current = this.previewRepeatWeekly(plan.request);
      const changedAt = Math.trunc(this.now());
      if (!current.ok || current.plan.rule.id !== plan.rule.id ||
          current.plan.rule.days.join('') !== plan.rule.days.join('') ||
          ruleClock(current.plan.rule) !== ruleClock(plan.rule) || current.plan.to.dueAt !== plan.to.dueAt ||
          current.plan.occurrenceId !== plan.occurrenceId || plan.to.dueAt <= changedAt) return repeatTimeStale;
      if (!this.store.reschedule(plan.request.id, plan.to, { id: plan.occurrenceId, changedAt })) return repeatTimeStale;
      if (!this.store.changeWeeklyRecurrence(plan.rule.id, plan.updated)) throw new Error('REPEAT_WEEKLY_CHANGE_FAILED');
      return { ok: true, message: `${plan.rule.content} · ${plan.updated.label} ${plan.request.clock}에 알려 드려요.`,
        repeatOccurrenceId: plan.occurrenceId };
    });
    if (reply.ok) this.changed();
    return reply;
  }
  /** One-time: cancel. Occurrence of a repeat: skip this time only and line up the next one. */
  cancel(id: string): ScheduleReply {
    this.tick();
    const { row, ok } = this.store.transaction(() => {
      const row = this.store.all().find(r => r.id === id);
      const ok = this.store.cancel(id);
      if (ok && row?.recurrence) {
        const rule = this.store.recurrences().find(r => r.id === row.recurrence!.id);
        if (rule) this.ensureNext(rule, Math.max(this.now(), row.dueAt));
      }
      return { row, ok };
    });
    this.changed();
    if (!ok) return { ok, message: '이미 취소한 알림입니다. 목록을 확인해 주세요.' };
    return { ok, message: row?.recurrence ? '이번 회차만 건너뜁니다. 다음 회차는 그대로 챙길게요.' : '알림을 취소했습니다.' };
  }
  /**
   * Stop a repeat for good (D-075 A, 2026-10-20): no further occurrences, and every occurrence of the rule that is
   * still live (pending, or rung but unanswered) is cancelled too. Completed rows stay as history: the caller names
   * the occurrences whose result is already answered ('했어요', 2026-10-23 audit item 1), and those rows are left as they are.
   */
  stopRecurrence(id: string, completedIds: Iterable<string> = []): ScheduleReply & { cancelledIds: string[] } {
    this.tick();
    const rule = this.store.recurrences().find(r => r.id === id);
    if (!rule || rule.status !== 'active') return { ok: false, message: '이미 멈춘 반복 알림입니다. 목록을 확인해 주세요.', cancelledIds: [] };
    const cancelledIds: string[] = [], completed = new Set(completedIds);
    this.store.transaction(() => {
      this.store.stopRecurrence(id);
      for (const row of this.store.all())
        if (row.recurrence?.id === id && row.status !== 'cancelled' && !completed.has(row.id) && this.store.cancel(row.id)) cancelledIds.push(row.id);
    });
    this.changed();
    return { ok: true, cancelledIds, message: `${rule.label} ${pad(rule.hour)}:${pad(rule.minute)} 반복 알림을 멈췄습니다. 오늘 회차의 결과 확인도 함께 끝냈고, 지난 기록은 남아 있어요.` };
  }
  /**
   * Move a one-time pending item to a new instant (2026-10-26 A2). The old row is cancelled and a new row with the
   * same kind, content and time zone is inserted in one transaction, so the history shows what was asked first.
   * Repeat occurrences and rows that already rang are refused: those are skip/stop or result-card matters.
   */
  move(id: string, newId: string, to: { dueAt: number; localDateTime: string; utcOffsetMinutes: number }): ScheduleReply & { newId?: string } {
    this.tick();
    const row = this.store.all().find(r => r.id === id);
    if (!row || row.status !== 'pending') return { ok: false, message: '이미 울렸거나 취소한 알림이라 시각을 바꿀 수 없어요. 목록을 확인해 주세요.' };
    if (row.recurrence) return { ok: false, message: '반복 알림의 시각 변경은 아직 못 해요. 반복을 멈추고 새로 등록해 주세요.' };
    if (!/^[\w-]{1,80}$/.test(newId) || this.store.all().some(r => r.id === newId)) return { ok: false, message: '새 입력으로 다시 확인해 주세요.' };
    if (to.dueAt <= this.now()) return { ok: false, message: '옮기려는 시각이 이미 지났어요. 더 뒤의 시각을 알려 주세요.' };
    const now = Math.trunc(this.now());
    this.store.transaction(() => {
      if (!this.store.cancel(id)) throw new Error('MOVE_CANCEL_FAILED');
      this.store.insert({ id: newId, kind: row.kind, content: row.content, dueAt: to.dueAt, localDateTime: to.localDateTime,
        timeZone: row.timeZone, utcOffsetMinutes: to.utcOffsetMinutes }, now);
      this.store.moveLink(id, newId);
    });
    this.changed();
    return { ok: true, newId, message: `${row.content} ${row.kind === 'alarm' ? '알람' : '리마인더'}을 ${to.localDateTime}으로 옮겼어요.` };
  }
  /**
   * Put a one-time item that already rang at a new time (the child's suggestion, D-089). The rung row stays as history;
   * a new pending row with the same kind, content and time zone takes the new time. Repeat occurrences are refused.
   */
  moveAfterRinging(id: string, newId: string, to: { dueAt: number; localDateTime: string; utcOffsetMinutes: number }): ScheduleReply & { newId?: string } {
    this.tick();
    const row = this.store.all().find(r => r.id === id);
    if (!row || (row.status !== 'due' && row.status !== 'acknowledged')) return { ok: false, message: '이미 끝났거나 취소한 알림이라 옮길 수 없어요. 목록을 확인해 주세요.' };
    if (row.recurrence) return { ok: false, message: '반복 알림의 한 회차는 옮길 수 없어요.' };
    if (!/^[\w-]{1,80}$/.test(newId) || this.store.all().some(r => r.id === newId)) return { ok: false, message: '새 입력으로 다시 확인해 주세요.' };
    if (to.dueAt <= this.now()) return { ok: false, message: '옮기려는 시각이 이미 지났어요. 더 뒤의 시각을 골라 주세요.' };
    this.store.transaction(() => {
      this.store.insert({ id: newId, kind: row.kind, content: row.content, dueAt: to.dueAt, localDateTime: to.localDateTime,
        timeZone: row.timeZone, utcOffsetMinutes: to.utcOffsetMinutes }, Math.trunc(this.now()));
      this.store.moveLink(id, newId);
    });
    this.changed();
    return { ok: true, newId, message: `${row.content} ${row.kind === 'alarm' ? '알람' : '리마인더'}을 ${to.localDateTime}으로 옮겼어요.` };
  }
  acknowledge(id: string): void { this.store.acknowledge(id); this.changed(); }
  displayed(id: string): void { this.store.displayed(id); }
  async openRepeatPages(target: PageTarget, mode: 'automatic' | 'manual'): Promise<boolean> {
    const open = this.options.openRepeatPage;
    const item = this.pageItem(target);
    if (!open || !item?.repeated || (mode === 'automatic' && !item.autoOpen)) return false;
    const pages = linksFromSnapshot(item).filter(link => link.kind === 'web');
    const results = await Promise.allSettled(pages.map(async link => open(link.url)));
    return results.length > 0 && results.every(result => result.status === 'fulfilled');
  }
  // v0.1 implementation assumption: a calendar promise follows the saved instant,
  // including wall-clock corrections; changing the display time zone does not reinterpret it.
  tick(): void {
    if (this.disposed) return;
    const now = this.now();
    for (const row of this.views()) {
      if (row.status !== 'pending' || row.dueAt > now) continue;
      const reason = now - row.dueAt > 2000 ? 'late' : 'on-time';
      const due = row.recurrence ? this.store.transaction(() => {
        if (!this.store.due(row.id, reason, row.dueAt)) return false;
        const rule = this.store.recurrences().find(r => r.id === row.recurrence!.id);
        if (rule) this.ensureNext(rule, Math.max(now, row.dueAt));
        return true;
      }) : this.store.due(row.id, reason, row.dueAt);
      if (!due) continue;
      // Only the committed pending → due transition can launch pages. Recovery and snoozes never replay it.
      if (row.repeatPageCount && now - row.dueAt <= REPEAT_PAGE_WINDOW_MS && this.options.openRepeatPage) {
        void this.openRepeatPages(row, 'automatic').catch(() => console.error('반복 일정 웹페이지 열기 실패'));
      }
      this.changed();
      if (!this.notify) continue; // Explicit app-only integration: never claim an OS request.
      this.store.delivery(row.id, 'requested');
      try {
        this.notify({ ...row, status: 'due', reason, systemDelivery: 'requested' }, state => {
          if (this.disposed) return;
          try { this.store.delivery(row.id, state); this.changed(); } catch { /* Recover as unknown after restart. */ }
        });
      } catch { this.store.delivery(row.id, 'failed'); }
      this.changed();
    }
  }
  dispose(): void { this.disposed = true; this.discard(); this.forgetQuestion(); this.store.close(); }
}

const pad = (value: number) => String(value).padStart(2, '0');
/** Stable per-day id so a missed/rescheduled occurrence never collides with the next one. */
const occurrenceId = (ruleId: string, occurrence: Occurrence) => `${ruleId}-${occurrence.localDateTime.slice(0, 10).replaceAll('-', '')}`;
