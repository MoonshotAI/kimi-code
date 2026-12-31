import { isWindowsPath } from '../../core/lib/workspacePathInput';
import { configStore } from '../stores/config';

export function permissionManualDescKey(): string {
  return isWindowsPath(configStore().homeDir) ? 'status.permissionManualDescWindows' : 'status.permissionManualDesc';
}
