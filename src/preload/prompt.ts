import { contextBridge, ipcRenderer } from 'electron';
import type { GuideAction } from '../shared/onboarding';
import type { BundlePanelAPI } from '../shared/bundle-links';
import type { PageTarget } from '../shared/page-link';

contextBridge.exposeInMainWorld('onboarding', {
  read: () => ipcRenderer.invoke('onboarding:read'),
  onResultShown: (listener: () => void) => { ipcRenderer.on('onboarding:result-shown', () => listener()); },
  proposalViewed: (id: string, round: number) => ipcRenderer.invoke('onboarding:proposal-viewed', id, round),
  act: (action: GuideAction, id?: string) => ipcRenderer.invoke('onboarding:act', action, id),
  subscribe: (listener: () => void) => {
    ipcRenderer.on('onboarding:changed', listener);
    return () => ipcRenderer.removeListener('onboarding:changed', listener);
  },
});

contextBridge.exposeInMainWorld('notificationGuidance', {
  available: () => ipcRenderer.invoke('notification-guidance:available'),
  introduction: () => ipcRenderer.invoke('notification-guidance:introduction'),
  read: () => ipcRenderer.invoke('notification-guidance:read'),
  openSettings: () => ipcRenderer.invoke('notification-guidance:open-settings'),
});
contextBridge.exposeInMainWorld('appPanel', {
  available: process.platform === 'darwin',
  choose: ({ kind, id }: PageTarget) => ipcRenderer.invoke('app-link:choose', kind, id),
  remove: ({ kind, id }: PageTarget) => ipcRenderer.invoke('app-link:remove', kind, id),
  open: ({ kind, id }: PageTarget) => ipcRenderer.invoke('app-link:open', kind, id),
});
contextBridge.exposeInMainWorld('bundlePanel', {
  read: ({ kind, id }) => ipcRenderer.invoke('bundle-link:read', kind, id),
  addWeb: ({ kind, id }, revision, url) => ipcRenderer.invoke('bundle-link:add-web', kind, id, revision, url),
  setAutoOpen: ({ kind, id }, revision, enabled) => ipcRenderer.invoke('bundle-link:auto-open', kind, id, revision, enabled),
  chooseApp: ({ kind, id }, revision, replace) => ipcRenderer.invoke('bundle-link:choose-app', kind, id, revision, replace ?? null),
  remove: ({ kind, id }, revision, index) => ipcRenderer.invoke('bundle-link:remove', kind, id, revision, index),
  open: ({ kind, id }) => ipcRenderer.invoke('bundle-link:open', kind, id),
} satisfies BundlePanelAPI);

contextBridge.exposeInMainWorld('pagePanel', {
  read: ({ kind, id }: PageTarget) => ipcRenderer.invoke('page:read', kind, id),
  save: ({ kind, id }: PageTarget, url: string | null, autoOpen?: boolean) => ipcRenderer.invoke('page:save', kind, id, url, autoOpen),
  open: ({ kind, id }: PageTarget) => ipcRenderer.invoke('page:open', kind, id),
});
contextBridge.exposeInMainWorld('timerPanel', {
  quiet: (input: string) => ipcRenderer.invoke('quiet:request', input),
  read: () => ipcRenderer.invoke('timer:read'),
  submit: (id: string, input: string) => ipcRenderer.invoke('timer:submit', id, input),
  confirmNamed: (id: string, mode: string, replace = false) => ipcRenderer.invoke('timer:confirm-named', id, mode, replace),
  cancel: (id: string) => ipcRenderer.invoke('timer:cancel', id),
  acknowledge: (id: string) => ipcRenderer.invoke('timer:ack', id),
  displayed: (id: string) => ipcRenderer.invoke('timer:displayed', id),
  close: () => ipcRenderer.invoke('prompt:close'),
  subscribe: (listener: () => void) => {
    ipcRenderer.on('timer:changed', listener);
    return () => ipcRenderer.removeListener('timer:changed', listener);
  },
  onClose: (listener: () => void) => {
    ipcRenderer.on('prompt:closed', listener);
    return () => ipcRenderer.removeListener('prompt:closed', listener);
  },
  settings: (section: string) => ipcRenderer.invoke('prompt:settings', section),
  onOpen: (listener: (todayGuide?: number | 'evening', settings?: import('../shared/notification-guidance').SettingsSection) => void) => {
    const receive = (_event: Electron.IpcRendererEvent, todayGuide?: number | 'evening',
      settings?: import('../shared/notification-guidance').SettingsSection) => listener(todayGuide, settings);
    ipcRenderer.on('prompt:opened', receive);
    return () => ipcRenderer.removeListener('prompt:opened', receive);
  },
});
contextBridge.exposeInMainWorld('schedulePanel', {
  read: () => ipcRenderer.invoke('schedule:read'),
  preview: (id: string, input: string, changingTime = false) => ipcRenderer.invoke(changingTime ? 'schedule:practice-time' : 'schedule:preview', id, input),
  chooseShortMonth: (id: string, policy: string) => ipcRenderer.invoke('schedule:short-month', id, policy),
  confirm: (id: string, clock?: string, addCalendar = false) => clock === undefined
    ? ipcRenderer.invoke('schedule:confirm', id, addCalendar)
    : ipcRenderer.invoke('schedule:confirm-time', id, clock, addCalendar),
  confirmAITimer: (id: string, mode: string, replace = false) => ipcRenderer.invoke('schedule:ai-timer-confirm', id, mode, replace),
  discard: () => ipcRenderer.invoke('schedule:discard'),
  cancel: (id: string) => ipcRenderer.invoke('schedule:cancel', id),
  acknowledge: (id: string) => ipcRenderer.invoke('schedule:ack', id),
  displayed: (id: string) => ipcRenderer.invoke('schedule:displayed', id),
  subscribe: (listener: () => void) => {
    ipcRenderer.on('schedule:changed', listener);
    return () => ipcRenderer.removeListener('schedule:changed', listener);
  },
});

contextBridge.exposeInMainWorld('assistantPanel', {
  read: () => ipcRenderer.invoke('assistant:read'),
  action: (action: import('../shared/assistant-panel').PanelAction) => ipcRenderer.invoke('assistant:action', action),
  submitTimer: (id: string, input: string, mode: import('../shared/assistant-panel').TimerMenu, replace = false) =>
    ipcRenderer.invoke('assistant:submit-timer', id, input, mode, replace),
  snack: () => ipcRenderer.invoke('assistant:snack'),
  editPreview: (token: string, input: string) => ipcRenderer.invoke('assistant:edit-preview', token, input),
  applyEdit: (token: string, keys: string[]) => ipcRenderer.invoke('assistant:edit-apply', token, keys),
  subscribe: (listener: () => void) => {
    ipcRenderer.on('assistant:changed', listener);
    return () => ipcRenderer.removeListener('assistant:changed', listener);
  },
});
contextBridge.exposeInMainWorld('todayPanel', {
  ask: (text: string) => ipcRenderer.invoke('today:ask', text),
  read: () => ipcRenderer.invoke('today:read'),
  morningViewed: (token: number) => ipcRenderer.invoke('today:morning-viewed', token),
});
contextBridge.exposeInMainWorld('queryPhrasePanel', {
  list: () => ipcRenderer.invoke('query-phrase:list'),
  preview: (phrase: string, target: string) => ipcRenderer.invoke('query-phrase:preview', phrase, target),
  teach: (text: string) => ipcRenderer.invoke('query-phrase:teach', text),
  confirm: (token: string) => ipcRenderer.invoke('query-phrase:confirm', token),
  remove: (phrase: string, target: string) => ipcRenderer.invoke('query-phrase:remove', phrase, target),
  discard: () => ipcRenderer.invoke('query-phrase:discard'),
});
contextBridge.exposeInMainWorld('memoPanel', {
  ask: (text: string) => ipcRenderer.invoke('memo:ask', text),
  confirm: (token: string) => ipcRenderer.invoke('memo:confirm', token),
  remove: (id: string) => ipcRenderer.invoke('memo:remove', id),
  discard: () => ipcRenderer.invoke('memo:discard'),
});
contextBridge.exposeInMainWorld('requestRoute', {
  route: (text: string) => ipcRenderer.invoke('request:route', text),
});

contextBridge.exposeInMainWorld('taskPanel', {
  ask: (text: string, practiceId = '') => ipcRenderer.invoke('task:ask', text, practiceId),
  prepare: (id: string, action: string, date = '') => ipcRenderer.invoke('task:prepare', id, action, date),
  confirm: (token: string) => ipcRenderer.invoke('task:confirm', token),
  complete: (id: string) => ipcRenderer.invoke('task:complete', id),
  preparationLinks: (id: string) => ipcRenderer.invoke('task:preparation-links', id),
  setPreparationLink: (id: string, expected: string, schedule: string) =>
    ipcRenderer.invoke('task:preparation-link', id, expected, schedule),
  addCheck: (id: string, text: string) => ipcRenderer.invoke('task:check-add', id, text),
  completeCheck: (id: string, checkId: string) => ipcRenderer.invoke('task:check-complete', id, checkId),
  discard: () => ipcRenderer.invoke('task:discard'),
});

contextBridge.exposeInMainWorld('appleCalendar', {
  state: () => ipcRenderer.invoke('apple-calendar:state'),
  introduction: () => ipcRenderer.invoke('apple-calendar:introduction'),
  connect: (provider: string) => ipcRenderer.invoke('apple-calendar:connect', provider),
  select: (token: string, index: number, confirmed: boolean) => ipcRenderer.invoke('apple-calendar:select', token, index, confirmed),
  doneChoosing: () => ipcRenderer.invoke('apple-calendar:done-choosing'),
  disconnect: () => ipcRenderer.invoke('apple-calendar:disconnect'),
  answer: (token: string, add: boolean) => ipcRenderer.invoke('apple-calendar:answer', token, add),
  retry: (key: string) => ipcRenderer.invoke('apple-calendar:retry', key),
  forget: (key: string) => ipcRenderer.invoke('apple-calendar:forget', key),
});
