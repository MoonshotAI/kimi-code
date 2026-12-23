export type LaunchActionPayload =
  | { action: 'new-chat' }
  | { action: 'open-workspace'; root: string; newChat?: boolean }
  | { action: 'open-session'; sessionId: string }
  | { action: 'pr-preview'; pr: number }
  | { action: 'plugin-deep-link'; url: string }
  | { action: 'plugin-install'; source?: string; catalogId?: string };
