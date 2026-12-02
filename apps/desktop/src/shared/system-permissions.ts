import {
  SYSTEM_PERMISSION_IDS,
  type SystemPermissionAction,
  type SystemPermissionId,
  type SystemPermissionItem,
  type SystemPermissionsQuery,
  type SystemPermissionsSnapshot,
  type SystemPermissionStatus,
} from '@moonshot-ai/app-core/system-permissions';

export {
  SYSTEM_PERMISSION_IDS,
  type SystemPermissionAction,
  type SystemPermissionId,
  type SystemPermissionItem,
  type SystemPermissionsQuery,
  type SystemPermissionsSnapshot,
  type SystemPermissionStatus,
} from '@moonshot-ai/app-core/system-permissions';

const PERMISSION_ID_SET = new Set<string>(SYSTEM_PERMISSION_IDS);
const PERMISSION_STATUSES = new Set<SystemPermissionStatus>([
  'granted',
  'denied',
  'restricted',
  'not-determined',
  'on-demand',
  'unknown',
]);
const PERMISSION_ACTIONS = new Set<SystemPermissionAction>(['check', 'request', 'open-settings', 'none']);

export function isSystemPermissionId(value: unknown): value is SystemPermissionId {
  return typeof value === 'string' && PERMISSION_ID_SET.has(value);
}

function isSystemPermissionItem(value: unknown): value is SystemPermissionItem {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<SystemPermissionItem>;
  return (
    isSystemPermissionId(candidate.id) &&
    (candidate.status === null ||
      (typeof candidate.status === 'string' && PERMISSION_STATUSES.has(candidate.status as SystemPermissionStatus))) &&
    typeof candidate.action === 'string' &&
    PERMISSION_ACTIONS.has(candidate.action as SystemPermissionAction) &&
    (candidate.requiresRestart === undefined || typeof candidate.requiresRestart === 'boolean')
  );
}

export function asSystemPermissionsSnapshot(value: unknown): SystemPermissionsSnapshot | null {
  if (typeof value !== 'object' || value === null) return null;
  const candidate = value as Partial<SystemPermissionsSnapshot>;
  if (typeof candidate.supported !== 'boolean') return null;
  if (!Array.isArray(candidate.items) || !candidate.items.every(isSystemPermissionItem)) return null;
  return { supported: candidate.supported, items: candidate.items };
}

export function asSystemPermissionsQuery(value: unknown): SystemPermissionsQuery | null {
  if (value === undefined) return {};
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const notificationPermission = (value as Record<string, unknown>)['notificationPermission'];
  if (
    notificationPermission !== undefined &&
    notificationPermission !== 'default' &&
    notificationPermission !== 'granted' &&
    notificationPermission !== 'denied'
  ) {
    return null;
  }
  return notificationPermission === undefined ? {} : { notificationPermission };
}
