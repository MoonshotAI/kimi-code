import { createDecorator } from '#/_base/di/instantiation';
import type { IDisposable } from '#/_base/di/lifecycle';
import type { PermissionMode } from '#/features/permission/agent/permissionPolicy/types';

export interface AgentPermissionModeMember {
  readonly agentId: string;
  readonly profileName: string | undefined;
  setMode(mode: PermissionMode): void;
}

export interface ISessionPermissionModeCoordinator {
  readonly _serviceBrand: undefined;

  join(member: AgentPermissionModeMember): IDisposable;
  pin(isPinned: (member: AgentPermissionModeMember) => boolean): IDisposable;
  broadcast(mode: PermissionMode): void;
}

export const ISessionPermissionModeCoordinator =
  createDecorator<ISessionPermissionModeCoordinator>('sessionPermissionModeCoordinator');
