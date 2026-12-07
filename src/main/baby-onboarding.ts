import { randomUUID } from 'node:crypto';
import type { TaskService } from '../assistant/tasks';
import type { BabyGuideProgress, OnboardingRepository } from '../storage/onboarding-repository';
import type { GuideAction, GuideView } from '../shared/onboarding';
import { normalizePageUrl } from '../shared/page-link';

export class BabyOnboarding {
  private progress: BabyGuideProgress | null;
  private visible = false;
  private armed = false;
  private openedUrl: string | null = null;
  private taskDate?: string;
  private canClean = false;
  private message?: string;

  constructor(private store: OnboardingRepository, private tasks: Pick<TaskService, 'record' | 'prepare' | 'confirm'>,
    private available: () => boolean, private changed: () => void, private failure: () => void) {
    this.progress = store.read('baby');
  }

  get menuLabel(): string {
    const step = this.progress?.step;
    if (!step || step === 'deferred') return '아기 안내 시작…';
    if (step === 'finished' || step === 'skipped') return '아기 안내 다시 보기…';
    return '아기 안내 이어하기…';
  }

  offer(): void {
    if (!this.progress && this.available()) this.open();
  }

  open(): void {
    if (!this.available()) return;
    this.visible = true;
    this.message = undefined;
    if (!this.progress) this.save('deferred', null);
    this.reconcile();
    this.changed();
  }

  hide(): boolean {
    if (!this.visible) return false;
    this.visible = this.armed = false;
    this.openedUrl = null;
    this.changed();
    return true;
  }

  view(): GuideView | null {
    if (!this.visible || !this.available()) return null;
    const step = this.progress?.step;
    return {
      stage: 'baby', step: !step || step === 'deferred' ? 'offer' : step,
      targetId: this.progress?.taskId ?? null,
      armedId: this.armed ? this.progress?.taskId ?? null : null,
      pageRequested: this.openedUrl !== null, taskDate: this.taskDate,
      timerEnded: false, timerUnavailable: false, canClean: this.canClean,
      skipped: step === 'cleanup' || step === 'skipped', message: this.message,
    };
  }

  accepts(id: string): boolean {
    return this.visible && this.available() && this.armed && this.progress?.step === 'task' && id === this.progress.taskId;
  }

  private save(step: BabyGuideProgress['step'], taskId = this.progress?.taskId ?? null): boolean {
    try {
      this.store.save('baby', { step, taskId });
      this.progress = { step, taskId };
      this.message = undefined;
      if (!taskId) this.taskDate = undefined;
      if (step !== 'cleanup') this.canClean = false;
      if (step !== 'task') this.armed = false;
      if (step !== 'page-open') this.openedUrl = null;
      this.changed();
      return true;
    } catch {
      this.problem('안내 진행을 저장하지 못했어요. 다시 확인해 주세요.');
      return false;
    }
  }

  private problem(message: string): void {
    this.failure();
    this.message = message;
    this.changed();
  }

  private reconcile(): void {
    const progress = this.progress;
    if (!progress?.taskId) return;
    try {
      const row = this.tasks.record(progress.taskId);
      const url = normalizePageUrl(row?.pageUrl);
      this.taskDate = row?.date;
      if (this.openedUrl !== url) this.openedUrl = null;
      if (progress.step === 'cleanup') {
        this.canClean = row?.status === 'pending';
      } else if (progress.step === 'task' && row?.status === 'pending') {
        this.save('task-list');
      } else if (progress.step === 'task-complete' && row?.status === 'done') {
        this.save('finished', null);
      } else if (row?.status !== 'pending' && (row || progress.step !== 'task')) {
        if (this.save('task', null)) {
          this.armed = false;
          this.message = '이전 체험 할 일이 남은 목록에 없어요. 새 할 일로 다시 체험할 수 있어요.';
        }
      } else if (progress.step === 'page-link' && url) {
        this.save('page-open');
      } else if ((progress.step === 'page-open' || progress.step === 'task-complete') && !url) {
        this.save('page-link');
      }
    } catch { this.problem('체험 할 일을 읽지 못했어요. 다시 확인해 주세요.'); }
  }

  taskChanged(id: string): void {
    if (!this.view() || id !== this.progress?.taskId) return;
    this.reconcile();
    this.changed();
  }

  pageRequested(id: string, url: string): void {
    if (!this.view() || id !== this.progress?.taskId || this.progress.step !== 'page-open') return;
    try {
      const row = this.tasks.record(id);
      if (row?.status === 'pending' && normalizePageUrl(row.pageUrl) === url) {
        this.openedUrl = url;
        this.changed();
      }
    } catch { this.problem('연결한 페이지를 확인하지 못했어요. 다시 시도해 주세요.'); }
  }

  act(action: GuideAction, id?: string): GuideView | null {
    const view = this.view();
    if (!view) return null;
    if (action === 'later' || action === 'pause') this.hide();
    else if (action === 'start' && ['offer', 'finished', 'skipped'].includes(view.step)) this.save('task', null);
    else if (action === 'arm' && view.step === 'task') {
      this.reconcile();
      if (this.progress?.step === 'task' && (this.progress.taskId || this.save('task', 'guide-' + randomUUID()))) this.armed = true;
    } else if (action === 'listed' && view.step === 'task-list' && id === view.targetId) {
      this.reconcile();
      if (this.progress?.step === 'task-list' && !this.message) {
        if (this.save('page-link')) this.reconcile();
      }
    } else if (action === 'seen' && view.step === 'page-open' && this.openedUrl && view.targetId) {
      try {
        const row = this.tasks.record(view.targetId);
        if (row?.status === 'pending' && normalizePageUrl(row.pageUrl) === this.openedUrl) this.save('task-complete');
        else { this.openedUrl = null; this.reconcile(); }
      } catch { this.problem('연결한 페이지를 확인하지 못했어요. 다시 시도해 주세요.'); }
    } else if (action === 'retry' && this.message) {
      this.message = undefined;
      this.reconcile();
    } else if (action === 'skip' && ['task', 'task-list', 'page-link', 'page-open', 'task-complete'].includes(view.step)) {
      if (this.save('cleanup')) this.reconcile();
    } else if (view.step === 'cleanup' && (action === 'keep' || action === 'clean')) {
      try {
        const target = view.targetId;
        if (action === 'clean' && target && this.tasks.record(target)?.status === 'pending') {
          const draft = this.tasks.prepare(target, 'cancel');
          if (draft.kind !== 'confirm' || !this.tasks.confirm(draft.token).ok) throw new Error('GUIDE_TASK_CLEANUP_FAILED');
        }
        this.save('skipped', null);
      } catch { this.problem('체험 할 일을 취소하지 못했어요. 다시 시도하거나 그대로 둘 수 있어요.'); }
    }
    this.changed();
    return this.view();
  }
}
