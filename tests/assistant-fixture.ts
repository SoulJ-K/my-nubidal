import { BrowserWindow } from 'electron';
import path from 'node:path';
import type { TimerService } from '../src/assistant/timer';
import type { ReminderService } from '../src/assistant/reminders';
import { PanelController } from '../src/assistant/panel-controller';
import { FollowupService } from '../src/assistant/followup';
import { FollowupRepository } from '../src/storage/followup-repository';
import type { AssistantPanelAPI } from '../src/shared/assistant-panel';

/** Only the caller's temporary directory; never opens a pet or a native notification. */
export function createAssistantFixture(directory: string, timers: TimerService, schedules: ReminderService,
  now: () => number, changed: () => void, stage: () => 'egg' | 'baby' = () => 'egg',
  resultWindow?: { win: BrowserWindow; page: string }) {
  const followups = new FollowupService(new FollowupRepository(directory), now, changed);
  const controller = new PanelController(timers, schedules, followups, stage, changed,
    async () => ({ ok: false, message: '검사에서는 실제 간식을 실행하지 않습니다.' }), now);
  const cardPage = resultWindow?.page ?? path.join(__dirname, '../src/renderer/result-card.html');
  const card = resultWindow?.win ?? new BrowserWindow({ show: false, webPreferences: {
    preload: path.join(__dirname, '../src/preload/prompt.js'),
    sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true,
  } });
  const api: Omit<AssistantPanelAPI, 'subscribe'> = {
    read: async () => controller.state(),
    action: action => controller.action(action),
    submitTimer: async (id, input, mode, replace) => controller.submitTimer(id, input, mode, replace),
    snack: () => controller.snack(),
    editPreview: async (token, input) => controller.editPreview(token, input),
    applyEdit: async (token, keys) => controller.applyEdit(token, keys),
  };
  return {
    assistant: { api, card, cardPage, today: (question?: string) => question === undefined ? controller.todaySnapshot() : controller.todayFor(question) }, controller, followups, card,
    // Load only after createPromptWindows registers the assistant IPC handlers.
    loadCard: () => resultWindow ? Promise.resolve() : card.loadFile(cardPage),
    dispose() { if (!card.isDestroyed()) card.destroy(); followups.dispose(); },
  };
}
