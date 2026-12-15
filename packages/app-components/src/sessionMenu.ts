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
  'copyLink',
  'export',
  'delete',
] as const;

export type SessionMenuAction = (typeof SESSION_MENU_ACTIONS)[number];

export type SessionMenuCopyTarget = 'id' | 'link';
