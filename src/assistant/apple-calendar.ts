import { randomUUID } from 'node:crypto';
import { AppleCalendarRepository, type CalendarSelection } from '../storage/apple-calendar-repository';
import { calendarNeedsSelection, isCalendarTarget, type CalendarChoice, type CalendarEvent, type CalendarReply, type CalendarResult, type CalendarState, type CalendarProvider, type CalendarTarget, type ConfirmedCalendarTarget } from '../shared/apple-calendar';

export interface AppleCalendarPort {
  list(ask: boolean, signal: AbortSignal): Promise<unknown[] | 'permission' | 'unavailable' | { message: string }>;
  confirm?(target: CalendarTarget, signal: AbortSignal): boolean | Promise<boolean>;
  discard?(): void;
  clear?(): void;
  save(delivery: { key: string; target: ConfirmedCalendarTarget; event: CalendarEvent }, checkOnly: boolean): Promise<CalendarResult>;
}

const sameTarget = (a: CalendarTarget, b: CalendarTarget) => a.provider === b.provider && a.id === b.id && a.sourceId === b.sourceId;
const sameLabel = (a: CalendarTarget, b: CalendarTarget) => a.name === b.name && a.source === b.source;
const noCalendar = '펫에만 저장했어요.';
const stillSaving: CalendarReply = { message: '연결한 캘린더가 아직 저장을 처리하고 있어요. 끝난 뒤 저장 여부를 확인해 주세요.', calendarIssue: true };
export const calendarReconfirmation = {
  ok: false, message: '연결된 캘린더가 바뀌었어요. 내용을 다시 보내 저장할 곳을 확인해 주세요.', calendarReconfirm: true,
} as const;
const results: Record<CalendarResult, CalendarReply> = {
  saved: { message: '캘린더에도 추가했어요.' },
  authentication: { message: 'Google 인증이 만료되었거나 해제됐어요. 펫 메뉴의 「설정」에서 같은 계정과 캘린더를 다시 연결해 주세요.', calendarIssue: true },
  unconfirmed: { message: calendarNeedsSelection, calendarIssue: true },
  retry: { message: '연결한 캘린더에 추가하지 못했어요. 펫 메뉴의 「설정」에서 다시 시도할 수 있어요.', calendarIssue: true },
  uncertain: { message: '캘린더 저장 여부를 확인하지 못했어요. 펫 메뉴의 「설정」에서 저장 여부를 다시 확인할 수 있어요.', calendarIssue: true },
  permission: { message: '캘린더 전체 접근이 꺼져 있어요. 시스템 설정에서 허용한 뒤 펫 메뉴의 「설정」에서 다시 시도하세요.', calendarIssue: true },
  missing: { message: '선택한 캘린더에 추가할 수 없어요. 펫 메뉴의 「설정」에서 같은 캘린더를 다시 골라 주세요.', calendarIssue: true },
};

/** Owns connection selection, per-window consent, and one write claim per persisted delivery. */
export class AppleCalendarService {
  private store: AppleCalendarRepository;
  private choosing?: { token: string; calendars: CalendarTarget[] };
  private choiceGeneration = 0;
  private connection?: AbortController;
  private offer?: { key: string; target: CalendarSelection; event: CalendarEvent; token: string };
  private active = new Map<string, Promise<CalendarReply>>();
  private disposed = false;
  private introductionChecked = false;

  constructor(directory: string, private ports: Partial<Record<CalendarProvider, AppleCalendarPort>>,
    private matchesPet: (key: string, event: CalendarEvent) => boolean, private waitMs = 15_000) { this.store = new AppleCalendarRepository(directory); }

  claimIntroduction(child: boolean): boolean {
    if (!child || this.disposed || this.introductionChecked || !Object.keys(this.ports).length) return false;
    const connected = this.store.target();
    const first = this.store.claimIntroduction();
    this.introductionChecked = true;
    return first && !connected;
  }

  selection(): CalendarSelection | null {
    try { return this.store.target(); } catch { return null; }
  }

  writableSelection(): CalendarSelection | null {
    const target = this.selection();
    return target && this.ports[target.provider] ? target : null;
  }

  selectionMatches(expected: CalendarSelection | null): boolean {
    const current = this.selection();
    return current && expected ? sameTarget(current, expected) && current.version === expected.version : current === expected;
  }

  state(): CalendarState {
    const target = this.store.target();
    const providers = (['icloud', 'google'] as const).filter(provider => this.ports[provider]);
    return { providers, target: target && { name: target.name, source: target.source, provider: target.provider },
      pending: this.store.pending().map(({ key, target, event, uncertain }) =>
        ({ key, targetName: target.name, event, uncertain })) };
  }

  async connect(provider: unknown): Promise<CalendarChoice> {
    const port = provider === 'icloud' || provider === 'google' ? this.ports[provider] : undefined;
    if (!port) return { message: '이 기기에서 연결할 수 없는 캘린더 서비스예요.' };
    if (this.active.size) return { message: stillSaving.message };
    this.doneChoosing();
    this.store.clearTarget();
    this.ports.google?.clear?.();
    const generation = this.choiceGeneration;
    const controller = this.connection = new AbortController();
    const calendars = await port.list(true, controller.signal);
    if (this.disposed || generation !== this.choiceGeneration) return { message: '캘린더 선택을 닫았어요.' };
    if (calendars === 'permission') return { message: '시스템 설정의 개인정보 보호 및 보안 → 캘린더에서 전체 접근을 허용해 주세요.' };
    if (calendars === 'unavailable') return { message: '이 앱에서 캘린더에 접근할 수 없어요.' };
    if (!Array.isArray(calendars)) return calendars;
    const eligible = calendars.filter(isCalendarTarget).filter(target => target.provider === provider);
    if (!eligible.length) return { message: '추가할 수 있는 캘린더를 찾지 못했어요.' };
    const distinct = eligible.filter(target => eligible.filter(other => sameLabel(target, other)).length === 1);
    if (!distinct.length) return { message: '같은 계정·캘린더 이름이 여럿 있어 구분할 수 없어요. Apple 캘린더에서 이름을 구분한 뒤 다시 골라 주세요.' };
    const token = randomUUID();
    this.choosing = { token, calendars: distinct };
    return { token, calendars: distinct.map(({ name, source }) => ({ name, source })) };
  }

  async select(token: unknown, index: unknown, userConfirmed: unknown): Promise<boolean> {
    const chosen = this.choosing;
    const target = chosen && chosen.token === token && typeof index === 'number' && Number.isInteger(index)
      ? chosen.calendars[index] : undefined;
    if (userConfirmed !== true || !target || this.active.size) return false;
    const generation = this.choiceGeneration;
    const port = this.ports[target.provider], controller = this.connection;
    if (!controller || !port) return false;
    const live = await port.list(false, controller.signal);
    if (this.disposed || this.active.size || generation !== this.choiceGeneration ||
      !Array.isArray(live)) return false;
    const matchingLabels = live.filter(isCalendarTarget).filter(entry => sameLabel(entry, target));
    const [confirmed] = matchingLabels;
    if (matchingLabels.length !== 1 || !sameTarget(confirmed, target)) return false;
    if (port.confirm && !await port.confirm(confirmed, controller.signal)) return false;
    if (this.disposed || this.active.size || generation !== this.choiceGeneration) return false;
    try { this.store.setTarget({ ...confirmed, confirmedByUser: true, version: randomUUID() }); }
    catch (error) { port.clear?.(); throw error; }
    this.doneChoosing();
    return true;
  }

  doneChoosing(): void {
    this.choiceGeneration++;
    this.choosing = undefined;
    this.connection?.abort();
    this.connection = undefined;
    this.ports.google?.discard?.();
  }
  closePrompt(): void { this.doneChoosing(); this.offer = undefined; }

  disconnect(): boolean {
    if (this.active.size) return false;
    this.closePrompt();
    this.store.disconnect();
    this.ports.google?.clear?.();
    return true;
  }

  /** Stage intent durably before the local save. An orphaned intent cannot send without a matching pet item. */
  async saveTimed(key: string, event: Extract<CalendarEvent, { kind: 'timed' }>,
    expected: CalendarSelection | null, savePet: () => { ok: boolean; message: string }): Promise<CalendarReply & { ok: boolean }> {
    if (!this.selectionMatches(expected)) return calendarReconfirmation;
    if (!expected) return savePet();
    let staged = false;
    try {
      this.store.enqueue(key, expected, event);
      staged = true;
    } catch { /* A storage failure leaves the independent pet write available. */ }
    let local: ReturnType<typeof savePet>;
    try { local = savePet(); }
    catch (error) {
      // Keep a durable intent if the write succeeded but its acknowledgement failed.
      // Otherwise a corrected time on retry must be able to stage its own event.
      try { if (staged && !this.matchesPet(key, event)) this.store.unstage(key); } catch { /* keep intent for recovery */ }
      throw error;
    }
    if (!local.ok) {
      if (staged) { try { this.store.unstage(key); } catch { /* A retry still requires a matching pet item. */ } }
      return local;
    }
    let calendar: CalendarReply;
    try { calendar = staged ? await this.retry(key) : { message: '캘린더 추가 요청을 저장하지 못했어요.', calendarIssue: true }; }
    catch { calendar = results.uncertain; }
    return { ...local, ...calendar, message: `${local.message} ${calendar.message}` };
  }

  /** Asked only after a new date-only task exists in the pet. The offer is intentionally ephemeral. */
  offerTask(key: string, event: Extract<CalendarEvent, { kind: 'all-day' }>, expected: CalendarSelection | null): CalendarReply | undefined {
    this.offer = undefined;
    if (!expected || !this.selectionMatches(expected)) return undefined;
    const token = randomUUID();
    this.offer = { key, target: expected, event, token };
    return { message: `할 일을 저장했어요. 「${expected.name}」 캘린더에도 추가할까요?`, calendarOffer: token };
  }

  async answer(token: unknown, add: unknown): Promise<CalendarReply> {
    const offer = this.offer;
    if (!offer || offer.token !== token || typeof add !== 'boolean') return { message: '캘린더 추가 선택이 끝났어요.' };
    this.offer = undefined;
    if (!add) return { message: noCalendar };
    try {
      if (!this.selectionMatches(offer.target)) return { message: '할 일은 펫에 저장했어요. 캘린더가 바뀌었으니 추가할 곳을 다시 확인해 주세요.' };
      this.store.enqueue(offer.key, offer.target, offer.event);
      const reply = await this.retry(offer.key);
      return { ...reply, message: `할 일을 저장했어요. ${reply.message}` };
    } catch { return { message: '할 일은 저장했어요. 연결한 캘린더에 추가하지 못했어요.', calendarIssue: true }; }
  }

  async retry(key: string): Promise<CalendarReply> {
    if (this.active.size) return stillSaving;
    const run = this.deliver(key).finally(() => this.active.delete(key));
    this.active.set(key, run);
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([run, new Promise<CalendarReply>(resolve => {
        deadline = setTimeout(() => resolve(stillSaving), this.waitMs);
      })]);
    } finally { clearTimeout(deadline); }
  }

  private async deliver(key: string): Promise<CalendarReply> {
    const row = this.store.get(key);
    if (!row) return this.store.wasSaved(key) ? results.saved : { message: '이미 처리한 캘린더 요청이에요.' };
    const target = this.store.target();
    if (!target || !sameTarget(target, row.target)) return { ...results.missing,
      message: '이 요청은 저장할 때 선택한 캘린더에만 다시 시도할 수 있어요. 해당 캘린더를 다시 연결해 주세요.' };
    const port = this.ports[target.provider];
    if (!port) return results.unconfirmed;
    if (!row.uncertain && !this.matchesPet(row.key, row.event)) {
      this.store.finish(key, 'forgotten');
      return { message: '현재 펫에 같은 내용의 항목이 없어 캘린더에 추가하지 않았어요.', calendarIssue: true };
    }
    if (!row.uncertain && !this.store.begin(key)) return results.uncertain;
    let outcome: CalendarResult;
    try { outcome = await port.save(row, row.uncertain); }
    catch { outcome = 'uncertain'; }
    if (this.disposed) return results.uncertain;
    const state = outcome === 'saved' ? 'saved' : outcome === 'uncertain' || row.uncertain ? 'uncertain' : 'ready';
    try {
      if ((outcome === 'missing' || outcome === 'unconfirmed' || outcome === 'authentication') && this.selectionMatches(target)) {
        this.store.clearTarget();
        port.clear?.();
      }
      this.store.finish(key, state);
    } catch { return results.uncertain; }
    return results[outcome];
  }

  forget(key: string): void {
    if (!this.active.has(key)) this.store.finish(key, 'forgotten');
  }
  dispose(): void { this.disposed = true; this.closePrompt(); this.store.close(); }
}
