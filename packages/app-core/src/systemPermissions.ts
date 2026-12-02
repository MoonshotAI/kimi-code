export const SYSTEM_PERMISSION_IDS = ['localNetwork', 'screenRecording'] as const;

export type SystemPermissionId = (typeof SYSTEM_PERMISSION_IDS)[number];

export type SystemPermissionStatus =
  | 'granted'
  | 'denied'
  | 'restricted'
  | 'not-determined'
  | 'unknown';

export type SystemPermissionAction = 'check' | 'request' | 'open-settings' | 'none';

export interface SystemPermissionItem {
  id: SystemPermissionId;
  status: SystemPermissionStatus | null;
  action: SystemPermissionAction;
  requiresRestart?: boolean;
}

export interface SystemPermissionsSnapshot {
  supported: boolean;
  items: SystemPermissionItem[];
}
