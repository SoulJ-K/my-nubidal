import type { RepeatTimeScope, Weekday } from './schedule';

/** User-facing state; notification receipt and task completion remain separate. */
export type ItemKind = 'timer' | 'alarm' | 'reminder';
export type TimerMenu = 'default' | 'pinned' | 'hidden';
export interface RepeatPreview {
  /** Device time zone used to calculate subsequent dates and display every instant. */
  timeZone: string;
  dates: readonly number[];
  /** Present for weekly rules, including daily, weekday and weekend repeats. */
  weekly?: { days: readonly Weekday[]; clock: string };
}
export interface PanelItem {
  reason?: 'on-time' | 'late' | 'recovered' | null;
  id: string; kind: ItemKind; title: string; dueAt: number;
  status: 'pending' | 'paused' | 'due'; remainingMs: number;
  delivery: string; menu?: TimerMenu; timerState?: string; acknowledged: boolean;
  /** Present on an occurrence of a weekday repeat. */
  recurrence?: { id: string; label: string };
  /** Saved occurrence and any subsequent occurrences available for preview. */
  repeatPreview?: RepeatPreview;
  canChangeRepeatTime?: true;
  hasPage?: true;
  appName?: string;
  bundleLinkCount?: number;
  /** True when the item already came due and is waiting for its next reminder (dueAt is that reminder). */
  reminderPending?: boolean;
  /** Identity of the current alarm/reminder occurrence for the child's summary navigation. */
  occurrenceKey?: string;
}
export interface ResultCard {
  id: string; kind: ItemKind; title: string; round: number; count: number;
  repeatPageCount?: number;
  undoUntil: number | null; completed: boolean;
  /** The child's 「아예 다른 때로 옮길까요?」 (D-089), with tomorrow at the item's own time already worked out. */
  proposal?: { tomorrowAt: number; tomorrowLabel: string } | null;
}
export interface AssistantPanelState {
  canBundleLinks?: boolean;
  canTeachPhrases?: boolean;
  canLinkPreparation?: boolean;
  warning?: string;
  stage: 'egg' | 'baby'; items: PanelItem[]; card: ResultCard | null;
}
export interface PanelReply {
  ok: boolean; message: string; needsPinConfirmation?: boolean; moveAt?: number;
  repeatTimeToken?: string; repeatTimeStale?: true;
  repeatOccurrenceId?: string;
}
export type PanelAction = { kind: ItemKind; id: string; round?: number } & (
  { type: 'ack' | 'cancel' | 'done' | 'undo' | 'pause' | 'resume' | 'restart' } |
  { type: 'later'; delayMs: number } |
  { type: 'reopen-pages'; round: number } |
  { type: 'menu'; mode: TimerMenu; replace?: boolean } |
  { type: 'stop-repeat'; recurrenceId: string } |
  { type: 'repeat-time-preview'; dueAt: number; clock: string; scope: RepeatTimeScope } |
  { type: 'repeat-weekly-preview'; dueAt: number; days: string; clock: string } |
  { type: 'repeat-time-confirm' | 'repeat-time-discard'; token: string } |
  { type: 'move'; at: number } | { type: 'move-check'; input: string } | { type: 'decline-proposal' }
);
/** One item a spoken cancel/move request may mean; `rule:<id>` stops a repeat, `alarm:<id>`/`reminder:<id>` is a row. */
export interface EditCandidate {
  key: string; label: string; detail: string;
  /** Opens the repeat editor. Saving still requires a scope and its own confirmation. */
  repeatTime?: { id: string; kind: 'alarm' | 'reminder'; dueAt: number; clock: string };
}
/** A spoken change to existing items, waiting for the user to pick which (D-055: nothing changes before the button). */
export interface EditProposal {
  token: string;
  action: 'cancel' | 'reschedule';
  message: string;
  candidates: EditCandidate[];
  /** Offer a "모두" button (more than one candidate, or the sentence said 모두). */
  allowAll: boolean;
  checkList?: true;
  /** Shown on a reschedule: the time the chosen item moves to. */
  targetLabel?: string;
}
export type EditPreview = { kind: 'proposal'; proposal: EditProposal } |
  { kind: 'message'; message: string; checkList?: true; clarification?: { choices: { label: string; input: string }[] } } | null;
export interface AssistantPanelAPI {
  read(): Promise<AssistantPanelState>;
  /** A spoken cancel/move of existing alarms/reminders; null when the sentence is not one. Changes nothing. */
  editPreview(token: string, input: string): Promise<EditPreview>;
  /** Apply the proposal to the chosen candidate keys. */
  applyEdit(token: string, keys: string[]): Promise<PanelReply>;
  action(action: PanelAction): Promise<PanelReply>;
  submitTimer(id: string, input: string, mode: TimerMenu, replace?: boolean): Promise<PanelReply>;
  snack(): Promise<PanelReply>;
  subscribe(listener: () => void): () => void;
}
