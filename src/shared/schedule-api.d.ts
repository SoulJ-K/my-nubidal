interface Window {
  schedulePanel: {
    read(): Promise<import('./schedule').ScheduleRecord[]>;
    preview(id: string, input: string, changingTime?: boolean): Promise<import('./schedule').SchedulePreview>;
    chooseShortMonth(id: string, policy: import('./schedule').ShortMonthPolicy): Promise<import('./schedule').SchedulePreview>;
    confirmAITimer(id: string, mode: import('./timer').TimerMenu, replace?: boolean): Promise<import('./assistant-panel').PanelReply>;
    confirm(id: string, clock?: string, addCalendar?: boolean): Promise<import('./schedule').ScheduleReply>;
    discard(): Promise<void>;
    cancel(id: string): Promise<import('./schedule').ScheduleReply>;
    acknowledge(id: string): Promise<void>;
    displayed(id: string): Promise<void>;
    subscribe(listener: () => void): () => void;
  };
  requestRoute: {
    route(text: string): Promise<'timer' | 'calendar' | 'snack'>;
  };
}
