const IMPLICIT_WORKSPACE_ID_PREFIX = 'wd_';
const DEVICE_SEPARATOR = '@';

export interface DeviceWorkspaceRef {
  readonly workspaceId: string;
  readonly deviceId?: string;
}

export function qualifyDeviceWorkspaceId(deviceId: string, workspaceId: string): string {
  if (!workspaceId.startsWith(IMPLICIT_WORKSPACE_ID_PREFIX) || workspaceId.includes(DEVICE_SEPARATOR)) {
    return workspaceId;
  }
  return `${workspaceId}${DEVICE_SEPARATOR}${deviceId}`;
}

export function parseDeviceWorkspaceId(id: string): DeviceWorkspaceRef {
  const separator = id.indexOf(DEVICE_SEPARATOR);
  if (separator === -1 || !id.startsWith(IMPLICIT_WORKSPACE_ID_PREFIX)) return { workspaceId: id };
  return { workspaceId: id.slice(0, separator), deviceId: id.slice(separator + 1) };
}
