interface Window { assistantPanel: import('./assistant-panel').AssistantPanelAPI }
interface Window { todayPanel: import('./today-summary').TodayPanelAPI }
interface Window { queryPhrasePanel: import('./query-phrase').QueryPhrasePanelAPI }
interface Window { memoPanel: import('./memo').MemoPanelAPI }
interface Window { taskPanel: import('./task').TaskPanelAPI }
interface Window { bundlePanel: import('./bundle-links').BundlePanelAPI }
interface Window { appPanel: import('./app-link').AppPanelAPI }
interface Window { pagePanel: import('./page-link').PagePanelAPI }
interface Window { notificationGuidance: import('./notification-guidance').NotificationSettingsPanel }

interface Window { onboarding: import('./onboarding').GuideAPI }
