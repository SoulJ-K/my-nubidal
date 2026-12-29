import type { PanelAction, TimerMenu } from '../shared/assistant-panel';
import { isWeekdaySelection } from '../shared/schedule';
export function requestId(value: unknown): string {
  if (typeof value !== 'string' || !/^[\w-]{1,80}$/.test(value)) throw new Error('INVALID_ID');
  return value;
}
export function menuMode(value: unknown): TimerMenu {
  if (value !== 'default' && value !== 'pinned' && value !== 'hidden') throw new Error('INVALID_MENU');
  return value;
}
export function panelAction(value: unknown): PanelAction {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('INVALID_ACTION');
  const input = value as Record<string, unknown>;
  const id = requestId(input.id);
  const kind = input.kind;
  if (kind !== 'timer' && kind !== 'alarm' && kind !== 'reminder') throw new Error('INVALID_KIND');
  const type = input.type;
  if ((type === 'later' || type === 'done' || type === 'reopen-pages') && (!Number.isSafeInteger(input.round) || Number(input.round) < 0)) throw new Error('INVALID_ROUND');
  if (type === 'reopen-pages' && kind !== 'timer') return { kind, id, type, round: Number(input.round) };
  if (type === 'later') {
    if (!Number.isSafeInteger(input.delayMs) || Number(input.delayMs) < 60_000 || !Number.isSafeInteger(Date.now() + Number(input.delayMs))) throw new Error('INVALID_DELAY');
    return { kind, id, type, round: Number(input.round), delayMs: Number(input.delayMs) };
  }
  if (type === 'stop-repeat') {
    if (kind === 'timer') throw new Error('INVALID_ACTION');
    return { kind, id, type, recurrenceId: requestId(input.recurrenceId) };
  }
  if (kind !== 'timer' && type === 'repeat-time-preview') {
    if (typeof input.dueAt !== 'number' || !Number.isSafeInteger(input.dueAt) ||
        typeof input.clock !== 'string' || input.clock.length > 5 ||
        (input.scope !== 'once' && input.scope !== 'series')) throw new Error('INVALID_ACTION');
    return { kind, id, type, dueAt: input.dueAt, clock: input.clock, scope: input.scope };
  }
  if (kind !== 'timer' && type === 'repeat-weekly-preview') {
    if (typeof input.dueAt !== 'number' || !Number.isSafeInteger(input.dueAt) || !isWeekdaySelection(input.days) ||
        typeof input.clock !== 'string' || input.clock.length > 5)
      throw new Error('INVALID_ACTION');
    return { kind, id, type, dueAt: input.dueAt, days: input.days, clock: input.clock };
  }
  if (kind !== 'timer' && (type === 'repeat-time-confirm' || type === 'repeat-time-discard'))
    return { kind, id, type, token: requestId(input.token) };
  if (type === 'menu') {
    if (kind !== 'timer' || input.replace !== undefined && typeof input.replace !== 'boolean') throw new Error('INVALID_ACTION');
    return { kind, id, type, mode: menuMode(input.mode), replace: input.replace as boolean | undefined };
  }
  if (type === 'ack' || type === 'cancel' || type === 'done' || type === 'undo') return { kind, id, type, round: input.round as number | undefined };
  if (kind !== 'timer' && type === 'decline-proposal') return { kind, id, type };
  if (kind !== 'timer' && type === 'move') {
    if (!Number.isSafeInteger(input.at) || Number(input.at) <= 0) throw new Error('INVALID_ACTION');
    return { kind, id, type, at: Number(input.at) };
  }
  if (kind !== 'timer' && type === 'move-check') {
    if (typeof input.input !== 'string' || !input.input.trim() || input.input.length > 60) throw new Error('INVALID_ACTION');
    return { kind, id, type, input: input.input };
  }
  if (kind === 'timer' && (type === 'pause' || type === 'resume' || type === 'restart')) return { kind, id, type };
  throw new Error('INVALID_ACTION');
}
