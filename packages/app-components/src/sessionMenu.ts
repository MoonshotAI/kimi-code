export const SESSION_MENU_ACTIONS = [
  'emoji',
  'unread',
  'fork',
  'reload',
  'pin',
  'restore',
  'archive',
  'rename',
  'copyId',
  'export',
  'delete',
] as const;

export type SessionMenuAction = (typeof SESSION_MENU_ACTIONS)[number];

export type SessionMenuCopyStatus = 'idle' | 'copied' | 'failed';
