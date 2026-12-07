import { readLinkBundle } from './bundle-links.ts';
import type { CalendarReply } from './apple-calendar';
export const TASK_CHECKLIST_LIMIT = 30;
export const TASK_CHECK_TEXT_LIMIT = 120;

export interface TaskCheck {
  id: string;
  text: string;
  done: boolean;
}

/** Date-only tasks. Pure validation shared with offline backup tools. */
export interface TaskRecord {
  id: string; text: string; date: string; status: 'pending' | 'done' | 'cancelled';
  createdAt: number; updatedAt: number; completedAt: number | null;
  /** Optional in existing task documents. */
  pageUrl?: string;
  /** Stored app link. Older entries contain only the path. */
  appPath?: string;
  linkBundle?: string;
  checklist?: TaskCheck[];
  preparationScheduleId?: string;
  answeredPreparationScheduleIds?: string[];
}

export function validTaskCheckText(text: unknown): text is string {
  return typeof text === 'string' && text.length > 0 && text === text.trim() && [...text].length <= TASK_CHECK_TEXT_LIMIT;
}

function validChecklist(value: unknown): boolean {
  if (!Array.isArray(value) || value.length > TASK_CHECKLIST_LIMIT) return false;
  const ids = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !/^[\w-]{1,80}$/.test(item.id) ||
        ids.has(item.id) || !validTaskCheckText(item.text) || typeof item.done !== 'boolean') return false;
    ids.add(item.id);
  }
  return true;
}
export function validTaskDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) return false;
  const [y,m,d] = value.split('-').map(Number), date = new Date(Date.UTC(y,m-1,d));
  return date.getUTCFullYear() === y && date.getUTCMonth()+1 === m && date.getUTCDate() === d;
}
export function taskDate(at: number): string {
  const d = new Date(at); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
}
export function validPreparationScheduleId(value: unknown): value is string {
  return typeof value === 'string' && /^[\w.-]{1,160}$/.test(value);
}
export interface PreparationSchedule { id: string; title: string; when: string }
export interface PreparationLinkOptions {
  linkedId: string | null;
  schedules: PreparationSchedule[];
}
export interface PreparationOffer {
  taskTitle: string;
  scheduleTitle: string;
  from: string;
  to: string;
}
export function validateTask(value: unknown): asserts value is TaskRecord {
  const r = value as TaskRecord;
  if (!r || typeof r !== 'object' || typeof r.id !== 'string' || !/^[\w-]{1,80}$/.test(r.id) ||
    typeof r.text !== 'string' || !r.text.trim() || r.text !== r.text.trim() || [...r.text].length > 120 ||
    !validTaskDate(r.date) || !['pending','done','cancelled'].includes(r.status) ||
    (r.preparationScheduleId !== undefined && !validPreparationScheduleId(r.preparationScheduleId)) ||
    (r.answeredPreparationScheduleIds !== undefined && (!Array.isArray(r.answeredPreparationScheduleIds) ||
      !r.answeredPreparationScheduleIds.every(validPreparationScheduleId) ||
      new Set(r.answeredPreparationScheduleIds).size !== r.answeredPreparationScheduleIds.length)) ||
    (r.checklist !== undefined && !validChecklist(r.checklist)) ||
    (r.pageUrl !== undefined && typeof r.pageUrl !== 'string') ||
    (r.appPath !== undefined && typeof r.appPath !== 'string') ||
    !Number.isSafeInteger(r.createdAt) || r.createdAt < 0 || !Number.isSafeInteger(r.updatedAt) || r.updatedAt < r.createdAt ||
    (r.status === 'done' ? !Number.isSafeInteger(r.completedAt) || r.completedAt! < r.createdAt || r.completedAt! > r.updatedAt : r.completedAt !== null))
    throw new Error('TASK_STORAGE_INVALID');
  if (r.linkBundle !== undefined) readLinkBundle(r.linkBundle);
}
export type TaskReply = { kind: 'message'; message: string; error?: boolean } |
  { kind: 'confirm'; token: string; text: string; date: string; message: string; calendarTarget?: string };
export type TaskChangeReply = { ok: boolean; message: string };
export interface TaskPanelAPI {
  preparationLinks(id: string): Promise<PreparationLinkOptions | null>;
  setPreparationLink(id: string, expected: string, schedule: string): Promise<TaskChangeReply>;
  addCheck(id: string, text: string): Promise<TaskChangeReply>;
  completeCheck(id: string, checkId: string): Promise<TaskChangeReply>;
  ask(text: string, practiceId?: string): Promise<TaskReply | { kind: 'schedule' } | null>;
  prepare(id: string, action: 'cancel' | 'move', date?: string): Promise<TaskReply>;
  confirm(token: string): Promise<{ok: boolean} & CalendarReply>;
  complete(id: string): Promise<{ok: boolean; message: string}>;
  discard(): Promise<void>;
}
