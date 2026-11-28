export const SYSTEM_PERMISSION_IDS = [
  'localNetwork',
  'screenRecording',
  'microphone',
  'camera',
  'notifications',
  'folders',
  'cuAccessibility',
  'cuScreenRecording',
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
  group: 'app' | 'computerUse';
  status: SystemPermissionStatus;
  action: SystemPermissionAction;
  requiresRestart?: boolean;
}

export interface SystemPermissionsSnapshot {
  supported: boolean;
  computerUseInstalled: boolean;
  items: SystemPermissionItem[];
}

export interface SystemPermissionsQuery {
  notificationPermission?: string;
  computerUseInstalled?: boolean;
}

export function isComputerUsePermission(id: SystemPermissionId): id is 'cuAccessibility' | 'cuScreenRecording' {
  return id === 'cuAccessibility' || id === 'cuScreenRecording';
}
