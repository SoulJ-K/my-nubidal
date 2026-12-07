import path from 'node:path';
import type { AppleCalendarPort } from '../assistant/apple-calendar';
import type { CalendarResult } from '../shared/apple-calendar';

type CalendarAddon = { appleCalendar(request: string, reply: (json: string) => void): void };

export function macAppleCalendar(load: () => CalendarAddon =
  () => require(path.join(__dirname, '../../native/jarvis-dock-snack.node')) as CalendarAddon): AppleCalendarPort {
  const invoke = (command: object, beforeDispatchFailure: 'unavailable' | 'retry') => new Promise<unknown>(resolve => {
    try {
      const addon = load();
      const request = JSON.stringify(command);
      // The addon throws synchronously only before enqueueing. After dispatch, only its completion ends the operation.
      addon.appleCalendar(request, response => {
        try { resolve(JSON.parse(response)); } catch { resolve('uncertain'); }
      });
    } catch { resolve(beforeDispatchFailure); }
  });
  return {
    async list(ask) {
      const reply = await invoke({ operation: 'list', ask }, 'unavailable');
      if (reply === 'permission') return reply;
      return Array.isArray(reply) ? reply.map(row => ({ ...row, provider: 'icloud' })) : 'unavailable';
    },
    async save(delivery, checkOnly) {
      const reply = await invoke({ operation: 'save', ...delivery, checkOnly }, 'retry');
      const outcomes: readonly CalendarResult[] = ['saved', 'retry', 'uncertain', 'permission', 'missing', 'unconfirmed'];
      return outcomes.find(value => value === reply) ?? 'uncertain';
    },
  };
}
