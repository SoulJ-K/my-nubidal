import { randomUUID } from 'node:crypto';
import type { GuideProgress, OnboardingRepository } from '../storage/onboarding-repository';
import type { GuideAction, GuideView } from '../shared/onboarding';
import type { TimerRecord } from '../shared/timer';
import type { ScheduleRecord } from '../shared/schedule';
import type { PanelAction, PanelReply } from '../shared/assistant-panel';

const initial = (): GuideProgress => ({ step: 'intro', timerIds: [], timerId: null, scheduleIds: [], scheduleId: null, skipped: false });
const live = (row: TimerRecord | ScheduleRecord) => row.status === 'pending' || row.status === 'due' || row.status === 'paused';
const actions: readonly GuideAction[] = ['start', 'later', 'input-ready', 'arm', 'seen', 'retry', 'listed', 'pause', 'skip', 'clean', 'keep', 'delete-memo'];

export function isGuideAction(value: unknown): value is GuideAction {
  return actions.some(action => action === value);
}

export const isGuideId = (id: string) => id.startsWith('guide-');

interface GuideServices {
  timer(id: string): TimerRecord | undefined;
  schedule(id: string): ScheduleRecord | undefined;
  cancel(action: PanelAction): Promise<PanelReply>;
  awaitingResult?(kind: 'timer' | 'alarm' | 'reminder', id: string): boolean;
  available(): boolean;
  atEggStage?(): boolean;
  changed(): void;
  failure(): void;
}

export class EggOnboarding {
  private progress: GuideProgress | null;
  private visible = false;
  private offered = false;
  private armedId: string | null = null;
  private timerEnded = false;
  private timerUnavailable = false;
  private cleanupBusy = false;
  private canClean = false;
  private message?: string;

  constructor(private store: OnboardingRepository, freshEgg: boolean, private services: GuideServices) {
    this.progress = store.read('egg');
    if (!this.progress && freshEgg) this.save({ ...initial(), step: 'offer' });
  }

  get firstOfferPending(): boolean {
    return !this.offered && this.progress?.step === 'offer' && this.services.atEggStage?.() !== false;
  }

  get menuLabel(): string {
    if (this.firstOfferPending) return '알 첫 사용 안내…';
    if (this.progress?.step === 'finished' || this.progress?.step === 'skipped') return '알 안내 다시 보기…';
    if (!this.progress || this.progress.step === 'offer' || this.progress.step === 'deferred') return '알 안내 시작…';
    return '알 안내 이어하기…';
  }

  offer(): void {
    if (!this.firstOfferPending || !this.services.available()) return;
    this.offered = true;
    this.save({ ...initial(), step: 'deferred' });
    this.visible = true;
    this.services.changed();
  }

  open(): void {
    if (!this.services.available() || this.cleanupBusy) return;
    this.visible = true;
    if (this.progress?.step === 'offer') this.save({ ...initial(), step: 'deferred' });
    this.offered = true;
    this.message = undefined;
    this.reconcile();
    this.services.changed();
  }

  hide(): boolean {
    if (!this.visible) return false;
    this.visible = false;
    this.armedId = null;
    this.services.changed();
    return true;
  }

  view(): GuideView | null {
    if (!this.visible || !this.services.available()) return null;
    const step = !this.progress || this.progress.step === 'deferred' ? 'offer' : this.progress.step;
    return {
      stage: 'egg', step, armedId: this.armedId,
      targetId: step === 'waiting' ? this.timerId ?? null : this.scheduleId ?? null,
      timerEnded: this.timerEnded, timerUnavailable: this.timerUnavailable,
      canClean: this.canClean,
      skipped: this.progress?.skipped ?? false, message: this.message,
    };
  }

  private get timerId() { return this.progress?.timerId; }
  private get scheduleId() { return this.progress?.scheduleId; }

  private save(next: GuideProgress): boolean {
    try {
      this.store.save('egg', next);
      this.progress = next;
      this.message = undefined;
      if (next.step === 'cleanup') this.updateCleanup();
      else this.canClean = false;
      this.services.changed();
      return true;
    } catch {
      this.services.failure();
      this.message = '안내 진행을 저장하지 못했어요. 다시 시도해 주세요.';
      this.services.changed();
      return false;
    }
  }

  private step(step: GuideProgress['step']): boolean {
    return this.progress !== null && this.save({ ...this.progress, step });
  }

  accepts(id: string, kind: 'timer' | 'schedule'): boolean {
    const step = kind === 'timer' ? 'timer' : 'schedule';
    return this.visible && this.services.available() && this.progress?.step === step && this.armedId === id;
  }

  registered(id: string, kind: 'timer' | 'schedule'): void {
    if (!this.accepts(id, kind)) return;
    const record = kind === 'timer' ? this.services.timer(id) : this.services.schedule(id);
    if (!record || !live(record)) return;
    if (this.step(kind === 'timer' ? 'waiting' : 'list')) {
      this.armedId = null;
      if (kind === 'timer') this.timerChanged(id);
    }
    this.services.changed();
  }

  /** Called only on a matching timer event, never from an idle refresh. */
  timerChanged(id: string, clicked = false): void {
    if (id !== this.timerId || this.progress?.step !== 'waiting') return;
    const row = this.services.timer(id);
    const ended = row?.status === 'due' || row?.status === 'acknowledged';
    const unavailable = !row || row.status === 'cancelled' || row.reason === 'recovered' ||
      (ended && row.systemDelivery === 'not-requested') ||
      row.systemDelivery === 'failed' || row.systemDelivery === 'unsupported';
    if (clicked && ended && !unavailable) { this.step('schedule'); return; }
    if (ended !== this.timerEnded || unavailable !== this.timerUnavailable) {
      this.timerEnded = ended;
      this.timerUnavailable = unavailable;
      this.services.changed();
    }
  }

  itemChanged(id: string): void {
    if (id === this.timerId) this.timerChanged(id);
    if (id !== this.scheduleId || !this.progress || !['list', 'cancel'].includes(this.progress.step)) return;
    const row = this.services.schedule(id);
    if (this.progress.step === 'cancel' && row?.status === 'cancelled') this.step('cleanup');
    else if (!row || !live(row)) this.save({ ...this.progress, step: 'schedule', scheduleId: null });
  }

  private reconcile(): void {
    if (this.progress?.step === 'timer' && this.timerId) {
      const row = this.services.timer(this.timerId);
      if (row && row.status !== 'cancelled') this.step('waiting');
    }
    if (this.progress?.step === 'waiting' && this.timerId) this.timerChanged(this.timerId);
    if (this.progress?.step === 'schedule' && this.scheduleId) {
      const row = this.services.schedule(this.scheduleId);
      if (row && live(row)) this.step('list');
    }
    if (this.scheduleId) this.itemChanged(this.scheduleId);
    if (this.progress?.step === 'cleanup') this.updateCleanup();
  }

  async act(action: GuideAction, id?: string): Promise<GuideView | null> {
    const view = this.view();
    if (!view || this.cleanupBusy) return view;
    if (action === 'pause' || action === 'later') this.hide();
    else if (action === 'start' && ['offer', 'finished', 'skipped'].includes(view.step)) this.save(initial());
    else if (action === 'input-ready' && view.step === 'intro') this.step('timer');
    else if (action === 'arm' && (view.step === 'timer' || view.step === 'schedule') && !this.armedId && this.progress) {
      this.reconcile();
      if (this.progress.step !== view.step) return this.view();
      const timer = view.step === 'timer';
      const reserved = timer ? this.timerId : this.scheduleId;
      const alreadyUsed = reserved && (timer ? this.services.timer(reserved) : this.services.schedule(reserved));
      if (reserved && !alreadyUsed) this.armedId = reserved;
      else {
        const newId = 'guide-' + randomUUID();
        const list = timer ? 'timerIds' : 'scheduleIds';
        const current = timer ? 'timerId' : 'scheduleId';
        if (this.save({ ...this.progress, [list]: [...this.progress[list], newId], [current]: newId })) this.armedId = newId;
      }
    } else if (action === 'seen' && view.step === 'waiting' && this.timerId) {
      // A failure may arrive after the renderer drew the confirmation button.
      this.timerChanged(this.timerId);
      if (this.timerEnded && !this.timerUnavailable) this.step('schedule');
    } else if (action === 'retry' && view.step === 'waiting' && (this.timerEnded || this.timerUnavailable)) {
      this.timerEnded = false;
      this.timerUnavailable = false;
      if (this.progress) this.save({ ...this.progress, step: 'timer', timerId: null });
    } else if (action === 'listed' && view.step === 'list' && id === this.scheduleId && id) {
      const row = this.services.schedule(id);
      if (row && live(row)) this.step('cancel');
      else if (this.progress) this.save({ ...this.progress, step: 'schedule', scheduleId: null });
    } else if (action === 'skip' && this.progress && !['cleanup', 'finished', 'skipped'].includes(view.step)) {
      this.armedId = null;
      this.save({ ...this.progress, step: 'cleanup', skipped: true });
    } else if ((action === 'clean' || action === 'keep') && view.step === 'cleanup' && this.progress) {
      this.cleanupBusy = true;
      try {
        if (action === 'clean') await this.clean(this.progress);
        this.save({ ...initial(), step: this.progress.skipped ? 'skipped' : 'finished', skipped: this.progress.skipped });
      } catch {
        this.services.failure();
        this.message = '체험 항목을 모두 정리하지 못했어요. 다시 시도하거나 남아 있는 항목을 유지할 수 있어요.';
      } finally { this.cleanupBusy = false; }
    }
    this.services.changed();
    return this.view();
  }

  private canCancel(row: TimerRecord | ScheduleRecord): boolean {
    if (live(row)) return true;
    const kind = 'kind' in row ? row.kind : 'timer';
    return row.status === 'acknowledged' && this.services.awaitingResult?.(kind, row.id) === true;
  }

  private updateCleanup(): void {
    const progress = this.progress;
    if (!progress) return;
    try {
      this.canClean = progress.timerIds.some(id => {
        const row = this.services.timer(id);
        return row && this.canCancel(row);
      }) || progress.scheduleIds.some(id => {
        const row = this.services.schedule(id);
        return row && this.canCancel(row);
      });
    } catch { this.canClean = true; }
  }

  private async clean(progress: GuideProgress): Promise<void> {
    // IDs are reserved before the real insert. Retries touch only records still active under these exact IDs.
    for (const id of progress.timerIds) {
      const row = this.services.timer(id);
      if (row && this.canCancel(row) && !(await this.services.cancel({ type: 'cancel', kind: 'timer', id })).ok) {
        throw new Error('GUIDE_TIMER_CLEANUP_FAILED');
      }
    }
    for (const id of progress.scheduleIds) {
      const row = this.services.schedule(id);
      if (row && this.canCancel(row) && !(await this.services.cancel({ type: 'cancel', kind: row.kind, id })).ok) {
        throw new Error('GUIDE_SCHEDULE_CLEANUP_FAILED');
      }
    }
  }
}
