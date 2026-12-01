export const SYSTEM_PERMISSION_IDS = [
  'localNetwork',
  'screenRecording',
  'microphone',
  'camera',
  'notifications',
  'folders',
] as const;

export type SystemPermissionId = (typeof SYSTEM_PERMISSION_IDS)[number];

export type SystemPermissionStatus =
  | 'granted'
  | 'denied'
  | 'restricted'
  | 'not-determined'
  | 'on-demand'
  | 'unknown';

export type SystemPermissionAction = 'request' | 'open-settings' | 'none';

export interface SystemPermissionItem {
  id: SystemPermissionId;
  status: SystemPermissionStatus;
  action: SystemPermissionAction;
  requiresRestart?: boolean;
}

export interface SystemPermissionsSnapshot {
  supported: boolean;
  items: SystemPermissionItem[];
}

export interface SystemPermissionsQuery {
  notificationPermission?: string;
}
