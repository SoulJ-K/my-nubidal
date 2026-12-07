export type GuideStage = 'egg' | 'baby' | 'child';
export type EggGuideStep = 'offer' | 'intro' | 'timer' | 'waiting' | 'schedule' | 'list' | 'cancel' | 'cleanup' | 'finished' | 'skipped';
export type BabyGuideStep = 'offer' | 'task' | 'task-list' | 'page-link' | 'page-open' | 'task-complete' | 'cleanup' | 'finished' | 'skipped';
export type ChildGuideStep = 'offer' | 'child-time' | 'child-list' | 'memo-save' | 'memo-find' | 'memo-choice' | 'memo-delete' | 'finished' | 'skipped';
export type GuideStep = EggGuideStep | BabyGuideStep | ChildGuideStep;
export type GuideAction = 'start' | 'later' | 'input-ready' | 'arm' | 'seen' | 'retry' | 'listed' | 'pause' | 'skip' | 'clean' | 'keep' | 'delete-memo';
export interface GuideView {
  stage: GuideStage;
  step: GuideStep;
  targetId: string | null;
  armedId: string | null;
  timerEnded: boolean;
  timerUnavailable: boolean;
  canClean: boolean;
  skipped: boolean;
  pageRequested?: boolean;
  taskDate?: string;
  scheduleAt?: number;
  memoText?: string;
  memoOutcome?: 'kept' | 'removed';
  message?: string;
}
export interface GuideAPI {
  onResultShown(listener: () => void): void;
  proposalViewed(id: string, round: number): Promise<boolean>;
  read(): Promise<GuideView | null>;
  act(action: GuideAction, id?: string): Promise<GuideView | null>;
  subscribe(listener: () => void): () => void;
}
