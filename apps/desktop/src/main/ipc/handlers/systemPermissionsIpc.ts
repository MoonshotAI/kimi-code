import { ipcMain } from 'electron';
import { asSystemPermissionsQuery, isSystemPermissionId } from '../../../shared/system-permissions';
import { getSystemPermissions, openSystemPermissionSettings, requestSystemPermission } from '../../system/permissions-service';
import { IPC } from '../ipc-channels';
import { isMainRendererSender } from '../sender';

export function registerSystemPermissionsIpc(): void {
  ipcMain.handle(IPC.systemPermissionsGetAll, (event, value: unknown) => {
    if (!isMainRendererSender(event.sender)) throw new Error('system-permissions-get-all: unknown sender');
    const query = asSystemPermissionsQuery(value);
    if (query === null) throw new Error('system-permissions-get-all: invalid query');
    return getSystemPermissions(query);
  });
  ipcMain.handle(IPC.systemPermissionsRequest, (event, id: unknown, value: unknown) => {
    if (!isMainRendererSender(event.sender)) throw new Error('system-permissions-request: unknown sender');
    const query = asSystemPermissionsQuery(value);
    if (!isSystemPermissionId(id) || query === null) throw new Error('system-permissions-request: invalid request');
    return requestSystemPermission(id, query);
  });
  ipcMain.handle(IPC.systemPermissionsOpenSettings, (event, id: unknown) => {
    if (!isMainRendererSender(event.sender) || !isSystemPermissionId(id)) {
      throw new Error('system-permissions-open-settings: invalid request');
    }
    return openSystemPermissionSettings(id);
  });
}
