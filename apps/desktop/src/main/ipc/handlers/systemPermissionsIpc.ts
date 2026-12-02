import { ipcMain } from 'electron';
import { isSystemPermissionId } from '../../../shared/system-permissions';
import { getSystemPermissions, openSystemPermissionSettings, requestSystemPermission } from '../../system/permissions-service';
import { IPC } from '../ipc-channels';
import { isMainRendererSender } from '../sender';

export function registerSystemPermissionsIpc(): void {
  ipcMain.handle(IPC.systemPermissionsGetAll, (event) => {
    if (!isMainRendererSender(event.sender)) throw new Error('system-permissions-get-all: unknown sender');
    return getSystemPermissions();
  });
  ipcMain.handle(IPC.systemPermissionsRequest, (event, id: unknown) => {
    if (!isMainRendererSender(event.sender)) throw new Error('system-permissions-request: unknown sender');
    if (!isSystemPermissionId(id)) throw new Error('system-permissions-request: invalid request');
    return requestSystemPermission(id);
  });
  ipcMain.handle(IPC.systemPermissionsOpenSettings, (event, id: unknown) => {
    if (!isMainRendererSender(event.sender) || !isSystemPermissionId(id)) {
      throw new Error('system-permissions-open-settings: invalid request');
    }
    return openSystemPermissionSettings(id);
  });
}
