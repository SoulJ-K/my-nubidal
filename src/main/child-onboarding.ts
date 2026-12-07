import { randomUUID } from 'node:crypto';
import type { MemoService } from '../assistant/memos';
import type { GuideAction, GuideView } from '../shared/onboarding';
import type { ScheduleDraft, SchedulePreview, ScheduleRecord } from '../shared/schedule';
import type { ChildGuideProgress, OnboardingRepository } from '../storage/onboarding-repository';

const activeSchedule = (row?: ScheduleRecord) => row?.status === 'pending' || row?.status === 'due';

export class ChildOnboarding {
  private progress: ChildGuideProgress;
  private visible = false;
  private armed = false;
  private filled?: ScheduleDraft;
  private foundMemo: string | undefined;
  private message?: string;
  private memoText?: string;

  constructor(private store: Pick<OnboardingRepository, 'read' | 'save'>,
    private schedule: (id: string) => ScheduleRecord | undefined,
    private memos: Pick<MemoService, 'text' | 'remove'>, private available: () => boolean,
    private changed: () => void, private failure: () => void, private atChildStage = available) {
    this.progress = store.read('child') ?? {
      step: 'offer', scheduleId: null, scheduleAt: null, memoId: null, morningExplained: false, moveExplained: false,
    };
  }

  get menuLabel(): string {
    if (this.progress.step === 'offer') return '어린이 안내 시작…';
    if (this.progress.step === 'finished' || this.progress.step === 'skipped') return '어린이 안내 다시 보기…';
    return '어린이 안내 이어하기…';
  }

  open(): void {
    if (!this.available()) return;
    this.visible = true;
    this.reconcile();
  }

  hide(): boolean {
    if (!this.visible) return false;
    this.visible = this.armed = false;
    this.filled = this.foundMemo = this.message = this.memoText = undefined;
    this.changed();
    return true;
  }

  view(): GuideView | null {
    if (!this.visible || !this.available()) return null;
    const { step, scheduleId, scheduleAt, memoId, memoOutcome } = this.progress;
    const targetId = step === 'child-time' || step === 'child-list' ? scheduleId : memoId;
    return {
      stage: 'child', step, targetId, armedId: this.armed ? targetId : null,
      scheduleAt: scheduleAt ?? undefined, memoOutcome, message: this.message,
      memoText: step === 'memo-choice' || step === 'memo-delete' ? this.memoText : undefined,
      timerEnded: false, timerUnavailable: false, canClean: false, skipped: step === 'skipped',
    };
  }

  accepts(step: 'child-time' | 'memo-save', id: string): boolean {
    const view = this.view();
    return view?.step === step && view.armedId === id;
  }

  validateTime(reply: SchedulePreview, changingTime: boolean): boolean {
    const first = this.filled;
    this.filled = undefined;
    if (!reply.ok || reply.draft.recurrence) return false;
    const draft = reply.draft;
    if (changingTime) {
      return Boolean(first && !reply.filledTime && first.content === draft.content && first.kind === draft.kind &&
        first.localDateTime.slice(0, 10) === draft.localDateTime.slice(0, 10));
    }
    if (!reply.filledTime) return false;
    this.filled = draft;
    return true;
  }

  saved(id: string): void {
    if (this.view()?.targetId === id) this.reconcile();
  }

  memoResults(items: readonly { id: string }[]): void {
    const view = this.view();
    this.foundMemo = view?.step === 'memo-find' && view.targetId && items.some(row => row.id === view.targetId)
      ? view.targetId : undefined;
  }

  get aiHelp(): boolean { return this.atChildStage() && this.progress.aiHelp !== false; }

  setAIHelp(on: boolean): boolean {
    return this.atChildStage() && this.save({ aiHelp: on }, false);
  }

  get needsAIExplanation(): boolean { return this.aiHelp && this.progress.aiExplained !== true; }

  showAIExplanation(): boolean {
    return this.needsAIExplanation && this.save({ aiExplained: true }, false);
  }

  needsExplanation(kind: 'morning' | 'move'): boolean {
    return this.atChildStage() && !(kind === 'morning' ? this.progress.morningExplained : this.progress.moveExplained);
  }

  showExplanation(kind: 'morning' | 'move'): boolean {
    const key = kind === 'morning' ? 'morningExplained' : 'moveExplained';
    return this.needsExplanation(kind) && this.save({ [key]: true }, false);
  }

  act(action: GuideAction, id?: string): GuideView | null {
    const view = this.view();
    if (!view) return null;
    const { step, targetId } = view;
    if (action === 'pause' || action === 'later') this.hide();
    else if (action === 'start' && (step === 'offer' || step === 'finished' || step === 'skipped')) {
      this.save({ step: 'child-time', scheduleId: null, scheduleAt: null, memoId: null, memoOutcome: undefined });
    } else if (action === 'skip' && !['offer', 'finished', 'skipped'].includes(step)) {
      this.save({ step: 'skipped', scheduleId: null, scheduleAt: null, memoId: null });
    } else if (action === 'arm' && (step === 'child-time' || step === 'memo-save')) {
      this.reconcile();
      if (this.progress.step !== step || this.message) return this.view();
      const key = step === 'child-time' ? 'scheduleId' : 'memoId';
      if (this.progress[key] || this.save({ [key]: 'guide-' + randomUUID() })) {
        this.armed = true;
        this.changed();
      }
    } else if (action === 'listed' && id && id === targetId) {
      this.reconcile();
      if (step === 'child-list' && this.progress.step === step && !this.message) this.save({ step: 'memo-save' });
      if (step === 'memo-find' && this.progress.step === step && !this.message && this.foundMemo === id)
        this.save({ step: 'memo-choice' });
    } else if (action === 'delete-memo' && step === 'memo-choice') {
      if (this.save({ step: 'memo-delete' })) this.reconcile();
    } else if (action === 'keep' && (step === 'memo-choice' || step === 'memo-delete')) {
      this.reconcile();
      if (this.progress.step === step && !this.message) this.save({ step: 'finished', memoOutcome: 'kept' });
    } else if (action === 'clean' && step === 'memo-delete' && targetId) {
      try {
        if (this.memos.text(targetId) !== undefined) {
          const reply = this.memos.remove(targetId);
          if (reply.kind === 'message' && reply.error) throw new Error('GUIDE_MEMO_DELETE_FAILED');
        }
        if (this.memos.text(targetId) !== undefined) throw new Error('GUIDE_MEMO_STILL_PRESENT');
        this.save({ step: 'finished', memoOutcome: 'removed' });
      } catch { this.problem('체험 메모가 지워졌는지 확인하지 못했어요. 다시 확인해 주세요.'); }
    } else if (action === 'retry') this.reconcile();
    return this.view();
  }

  private reconcile(): void {
    this.message = undefined;
    const { step, scheduleId, scheduleAt, memoId } = this.progress;
    try {
      if ((step === 'child-time' || step === 'child-list') && scheduleId) {
        const row = this.schedule(scheduleId);
        if (step === 'child-time' && row && activeSchedule(row))
          this.save({ step: 'child-list', scheduleAt: row.dueAt });
        else if (step === 'child-list' && (!activeSchedule(row) || row?.dueAt !== scheduleAt) ||
            step === 'child-time' && row && !activeSchedule(row)) {
          if (this.save({ step: 'child-time', scheduleId: null, scheduleAt: null }))
            this.message = '체험 일정이나 시각이 바뀌었어요. 새 일정으로 다시 체험할 수 있어요.';
        }
      }
      if (memoId && ['memo-save', 'memo-find', 'memo-choice', 'memo-delete'].includes(step)) {
        const memo = this.memos.text(memoId);
        const exists = memo !== undefined;
        this.memoText = memo;
        if (step === 'memo-save' && exists) this.save({ step: 'memo-find' });
        else if (step === 'memo-delete' && !exists) this.save({ step: 'finished', memoOutcome: 'removed' });
        else if ((step === 'memo-find' || step === 'memo-choice') && !exists) {
          if (this.save({ step: 'memo-save', memoId: null }))
            this.message = '체험 메모가 사라졌어요. 새 메모로 다시 체험할 수 있어요.';
        }
      }
      this.changed();
    } catch { this.problem('체험 결과를 읽지 못했어요. 다시 확인해 주세요.'); }
  }

  private save(update: Partial<ChildGuideProgress>, notify = true): boolean {
    const next = { ...this.progress, ...update };
    try {
      this.store.save('child', next);
    } catch {
      if (notify) this.problem('안내 진행을 저장하지 못했어요. 다시 확인해 주세요.');
      else this.failure();
      return false;
    }
    if (notify) {
      if (next.step !== this.progress.step || next.scheduleId !== this.progress.scheduleId || next.memoId !== this.progress.memoId) {
        this.armed = false;
        this.filled = this.foundMemo = undefined;
      }
      if (next.step !== 'memo-find' && next.step !== 'memo-choice' && next.step !== 'memo-delete')
        this.memoText = undefined;
      this.message = undefined;
    }
    this.progress = next;
    if (notify) this.changed();
    return true;
  }

  private problem(message: string): void {
    this.failure();
    this.message = message;
    this.changed();
  }
}
