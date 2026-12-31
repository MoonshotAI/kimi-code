import { Event } from '#/_base/event';
import type {
  IAgentPermissionModeService,
  PermissionModeChangedContext,
} from '#/features/permission/agent/permissionMode/permissionMode';
import type { PermissionMode } from '#/features/permission/agent/permissionPolicy/types';

export function stubPermissionModeService(
  mode: () => PermissionMode,
): IAgentPermissionModeService {
  return {
    _serviceBrand: undefined,
    get mode() {
      return mode();
    },
    applyStartupDefault: () => {},
    setMode: () => {},
    setModeAndBroadcast: () => {},
    onDidChangeMode: Event.None as Event<PermissionModeChangedContext>,
  };
}
