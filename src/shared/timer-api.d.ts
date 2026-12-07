interface Window {
  timerPanel: {
    quiet(input: string): Promise<{ ok: boolean; message: string } | null>;
    read(): Promise<import('./timer').TimerView[]>;
    submit(id: string, input: string): Promise<import('./timer').TimerReply & { preview?: import('./schedule').SchedulePreview }>;
    confirmNamed(id: string, mode: import('./timer').TimerMenu, replace?: boolean): Promise<import('./assistant-panel').PanelReply & { timerReconfirm?: true }>;
    cancel(id: string): Promise<import('./timer').TimerReply>;
    acknowledge(id: string): Promise<void>;
    displayed(id: string): Promise<void>;
    close(): Promise<void>;
    subscribe(listener: () => void): () => void;
    onClose(listener: () => void): () => void;
    settings(section: import('./notification-guidance').SettingsSection): Promise<boolean>;
    onOpen(listener: (todayGuide?: number | 'evening', settings?: import('./notification-guidance').SettingsSection) => void): () => void;
  };
}
