export type SettingsSection = 'overview' | 'calendar' | 'notifications';

export type NotificationPermission = 'allowed' | 'denied' | 'not-determined' | 'unavailable' | 'error';

export interface NotificationGuidanceAPI {
  read(): Promise<NotificationPermission>;
  openSettings(): Promise<boolean>;
}

export interface NotificationSettingsPanel extends NotificationGuidanceAPI {
  available(): Promise<boolean>;
  introduction(): Promise<boolean>;
}
