import {
  SYSTEM_PERMISSION_IDS,
  isComputerUsePermission,
  type SystemPermissionAction,
  type SystemPermissionId,
  type SystemPermissionItem,
  type SystemPermissionsQuery,
  type SystemPermissionsSnapshot,
  type SystemPermissionStatus,
} from '@moonshot-ai/app-core/system-permissions';

export {
  SYSTEM_PERMISSION_IDS,
  isComputerUsePermission,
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
const PERMISSION_ACTIONS = new Set<SystemPermissionAction>(['request', 'open-settings', 'none']);

export function isSystemPermissionId(value: unknown): value is SystemPermissionId {
  return typeof value === 'string' && PERMISSION_ID_SET.has(value);
}

function isSystemPermissionItem(value: unknown): value is SystemPermissionItem {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<SystemPermissionItem>;
  return (
    isSystemPermissionId(candidate.id) &&
    (candidate.group === 'app' || candidate.group === 'computerUse') &&
    isComputerUsePermission(candidate.id) === (candidate.group === 'computerUse') &&
    typeof candidate.status === 'string' &&
    PERMISSION_STATUSES.has(candidate.status as SystemPermissionStatus) &&
    typeof candidate.action === 'string' &&
    PERMISSION_ACTIONS.has(candidate.action as SystemPermissionAction) &&
    (candidate.requiresRestart === undefined || typeof candidate.requiresRestart === 'boolean')
  );
}

export function asSystemPermissionsSnapshot(value: unknown): SystemPermissionsSnapshot | null {
  if (typeof value !== 'object' || value === null) return null;
  const candidate = value as Partial<SystemPermissionsSnapshot>;
  if (typeof candidate.supported !== 'boolean' || typeof candidate.computerUseInstalled !== 'boolean') return null;
  if (!Array.isArray(candidate.items) || !candidate.items.every(isSystemPermissionItem)) return null;
  return {
    supported: candidate.supported,
    computerUseInstalled: candidate.computerUseInstalled,
    items: candidate.items,
  };
}

export function asSystemPermissionsQuery(value: unknown): SystemPermissionsQuery | null {
  if (value === undefined) return {};
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const candidate = value as Record<string, unknown>;
  const notificationPermission = candidate['notificationPermission'];
  const computerUseInstalled = candidate['computerUseInstalled'];
  if (
    notificationPermission !== undefined &&
    notificationPermission !== 'default' &&
    notificationPermission !== 'granted' &&
    notificationPermission !== 'denied'
  ) {
    return null;
  }
  if (computerUseInstalled !== undefined && typeof computerUseInstalled !== 'boolean') return null;
  return {
    ...(notificationPermission !== undefined ? { notificationPermission } : {}),
    ...(computerUseInstalled !== undefined ? { computerUseInstalled } : {}),
  };
}
