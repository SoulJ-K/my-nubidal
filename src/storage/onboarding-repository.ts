import { DatabaseSync } from 'node:sqlite';
import { petDatabasePath } from './pet-repository';
import type { BabyGuideStep, ChildGuideStep, EggGuideStep, GuideStage } from '../shared/onboarding';

export interface GuideProgress {
  step: EggGuideStep | 'deferred';
  timerIds: string[];
  timerId: string | null;
  scheduleIds: string[];
  scheduleId: string | null;
  skipped: boolean;
}

export interface BabyGuideProgress {
  step: BabyGuideStep | 'deferred';
  taskId: string | null;
}

export interface ChildGuideProgress {
  step: ChildGuideStep;
  scheduleId: string | null;
  scheduleAt: number | null;
  memoId: string | null;
  memoOutcome?: 'kept' | 'removed';
  morningExplained: boolean;
  moveExplained: boolean;
  aiExplained?: true;
  aiHelp?: boolean;
}

const childSteps = new Set<ChildGuideStep>(['offer', 'child-time', 'child-list', 'memo-save', 'memo-find', 'memo-choice', 'memo-delete', 'finished', 'skipped']);
const steps = new Set(['offer', 'deferred', 'intro', 'timer', 'waiting', 'schedule', 'list', 'cancel', 'cleanup', 'finished', 'skipped']);
const babySteps = new Set(['deferred', 'task', 'task-list', 'page-link', 'page-open', 'task-complete', 'cleanup', 'finished', 'skipped']);
const validId = (value: unknown): value is string => typeof value === 'string' && /^guide-[a-f0-9-]{36}$/.test(value);
const validIds = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(validId);

/** An optional table in the existing pet database is included in the same snapshots and backups. */
export class OnboardingRepository {
  constructor(private userData: string) {}

  read(stage: 'egg'): GuideProgress | null;
  read(stage: 'baby'): BabyGuideProgress | null;
  read(stage: 'child'): ChildGuideProgress | null;
  read(stage: GuideStage): GuideProgress | BabyGuideProgress | ChildGuideProgress | null {
    const db = new DatabaseSync(petDatabasePath(this.userData), { readOnly: true, allowExtension: false, timeout: 1000 });
    try {
      if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='stage_onboarding'").get()) return null;
      const row = db.prepare('SELECT progress FROM stage_onboarding WHERE stage=?').get(stage);
      if (!row) return null;
      if (stage === 'child') {
        const value = JSON.parse(String(row.progress)) as ChildGuideProgress;
        if (!value || !childSteps.has(value.step) ||
            (value.scheduleId !== null && !validId(value.scheduleId)) ||
            (value.scheduleAt !== null && (!Number.isSafeInteger(value.scheduleAt) || !value.scheduleId)) ||
            (value.memoId !== null && !validId(value.memoId)) ||
            (value.step === 'child-list' && value.scheduleAt === null) ||
            (['memo-find', 'memo-choice', 'memo-delete'].includes(value.step) && !value.memoId) ||
            (value.memoOutcome !== undefined && value.memoOutcome !== 'kept' && value.memoOutcome !== 'removed') ||
            typeof value.morningExplained !== 'boolean' || typeof value.moveExplained !== 'boolean' ||
            (value.aiExplained !== undefined && value.aiExplained !== true) ||
            (value.aiHelp !== undefined && typeof value.aiHelp !== 'boolean'))
          throw new Error('ONBOARDING_INVALID_PROGRESS');
        return value;
      }
      if (stage === 'baby') {
        const value = JSON.parse(String(row.progress)) as BabyGuideProgress;
        if (!value || !babySteps.has(value.step) || (value.taskId !== null && !validId(value.taskId)) ||
            (['task-list', 'page-link', 'page-open', 'task-complete'].includes(value.step) && !value.taskId))
          throw new Error('ONBOARDING_INVALID_PROGRESS');
        return value;
      }
      const value = JSON.parse(String(row.progress)) as GuideProgress;
      if (!value || !steps.has(value.step) || !validIds(value.timerIds) || !validIds(value.scheduleIds) ||
          (value.timerId !== null && !value.timerIds.includes(value.timerId)) ||
          (value.scheduleId !== null && !value.scheduleIds.includes(value.scheduleId)) || typeof value.skipped !== 'boolean') throw new Error('ONBOARDING_INVALID_PROGRESS');
      return value;
    } finally { db.close(); }
  }

  save(stage: 'egg', progress: GuideProgress): void;
  save(stage: 'baby', progress: BabyGuideProgress): void;
  save(stage: 'child', progress: ChildGuideProgress): void;
  save(stage: GuideStage, progress: GuideProgress | BabyGuideProgress | ChildGuideProgress): void {
    const db = new DatabaseSync(petDatabasePath(this.userData), { allowExtension: false, timeout: 1000 });
    try {
      db.exec('PRAGMA synchronous = FULL; PRAGMA trusted_schema = OFF');
      db.exec('BEGIN IMMEDIATE');
      db.exec('CREATE TABLE IF NOT EXISTS stage_onboarding (stage TEXT PRIMARY KEY, progress TEXT NOT NULL) STRICT');
      db.prepare('INSERT INTO stage_onboarding VALUES (?, ?) ON CONFLICT(stage) DO UPDATE SET progress=excluded.progress')
        .run(stage, JSON.stringify(progress));
      db.exec('COMMIT');
    } finally { db.close(); }
  }
}
