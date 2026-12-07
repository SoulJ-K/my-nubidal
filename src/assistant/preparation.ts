import type { ScheduleRecord } from '../shared/schedule';
import { taskDate, validPreparationScheduleId, type PreparationLinkOptions, type PreparationOffer, type TaskChangeReply, type TaskRecord } from '../shared/task';
import type { TaskService } from './tasks';

interface Offer extends PreparationOffer {
  taskId: string;
  scheduleId: string;
  dueAt: number;
}

const stale: TaskChangeReply = { ok: false, message: '일정이나 할 일이 바뀌었거나 날짜가 지났어요. 목록에서 다시 확인해 주세요.' };

function tomorrow(at: number): string {
  const day = new Date(at);
  day.setHours(12, 0, 0, 0);
  day.setDate(day.getDate() + 1);
  return taskDate(day.getTime());
}

/** Only explicit links to saved, pending occurrences can generate offers. */
export class PreparationService {
  constructor(private tasks: TaskService, private schedules: () => readonly ScheduleRecord[],
    private enabled: () => boolean, private now = Date.now) {}

  links(taskId: string): PreparationLinkOptions | null {
    if (!this.enabled()) return null;
    const task = this.tasks.record(taskId);
    if (task?.status !== 'pending') return null;
    return {
      linkedId: task.preparationScheduleId ?? null,
      schedules: this.upcoming(this.now()).map(row => {
        const date = new Date(row.dueAt);
        return { id: row.id, title: row.content, when: `${taskDate(row.dueAt)} ${date.toTimeString().slice(0, 5)}` };
      }),
    };
  }

  setLink(taskId: string, expectedId: string, scheduleId: string): TaskChangeReply {
    if (!this.enabled()) return stale;
    const task = this.tasks.record(taskId);
    if (task?.status !== 'pending' || (task.preparationScheduleId ?? '') !== expectedId) return stale;
    if (scheduleId && !this.upcoming(this.now()).some(row => row.id === scheduleId)) return stale;
    const { preparationScheduleId, ...rest } = task;
    const next = scheduleId ? { ...rest, preparationScheduleId: scheduleId } : rest;
    if (!this.tasks.updatePreparation(task, next)) return stale;
    return { ok: true, message: scheduleId ? '준비 할 일을 일정에 연결했어요.' : '일정 연결을 해제했어요.' };
  }

  offer(): Offer | null {
    if (!this.enabled()) return null;
    const now = this.now(), today = taskDate(now), nextDay = tomorrow(now);
    const linked = this.tasks.records().filter(task => task.status === 'pending' && task.date !== today &&
      task.preparationScheduleId && !task.answeredPreparationScheduleIds?.includes(task.preparationScheduleId));
    if (!linked.length) return null;
    for (const schedule of this.upcoming(now)) {
      if (taskDate(schedule.dueAt) !== nextDay) continue;
      const task = linked.find(row => row.preparationScheduleId === schedule.id);
      if (task) return { taskId: task.id, scheduleId: schedule.id, taskTitle: task.text,
        scheduleTitle: schedule.content, dueAt: schedule.dueAt, from: task.date, to: today };
    }
    return null;
  }

  answer(offer: Offer, yes: boolean): TaskChangeReply {
    const now = this.now();
    if (!this.enabled() || offer.to !== taskDate(now) || offer.from === offer.to) return stale;
    const task = this.tasks.record(offer.taskId);
    if (!this.matchesTask(task, offer)) return stale;
    const schedule = this.upcoming(now).find(row => row.id === offer.scheduleId);
    if (!schedule || schedule.dueAt !== offer.dueAt || schedule.content !== offer.scheduleTitle ||
        taskDate(schedule.dueAt) !== tomorrow(now)) return stale;
    const next = { ...task, answeredPreparationScheduleIds: [...(task.answeredPreparationScheduleIds ?? []), offer.scheduleId],
      ...(yes && { date: offer.to, updatedAt: Math.max(task.updatedAt, now) }) };
    if (!this.tasks.updatePreparation(task, next)) return stale;
    return { ok: true, message: yes ? '펫의 할 일을 오늘로 옮겼어요.' : '할 일 날짜를 그대로 뒀어요.' };
  }

  private matchesTask(task: TaskRecord | undefined, offer: Offer): task is TaskRecord {
    return task?.status === 'pending' && task.date === offer.from && task.text === offer.taskTitle &&
      task.preparationScheduleId === offer.scheduleId && !task.answeredPreparationScheduleIds?.includes(offer.scheduleId);
  }

  private upcoming(now: number): ScheduleRecord[] {
    return this.schedules().filter(row => row.status === 'pending' && row.dueAt > now &&
      validPreparationScheduleId(row.id)).sort((a, b) => a.dueAt - b.dueAt || a.id.localeCompare(b.id));
  }
}
