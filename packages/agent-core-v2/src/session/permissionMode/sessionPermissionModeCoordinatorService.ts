import { Disposable, type IDisposable, toDisposable } from '#/_base/di/lifecycle';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import type { PermissionMode } from '#/agent/permissionPolicy/types';
import { LifecycleScope } from '#/app/scopes';

import {
  type AgentPermissionModeMember,
  ISessionPermissionModeCoordinator,
} from './sessionPermissionModeCoordinator';

export class SessionPermissionModeCoordinator
  extends Disposable
  implements ISessionPermissionModeCoordinator
{
  declare readonly _serviceBrand: undefined;

  private readonly members = new Set<AgentPermissionModeMember>();
  private readonly pinPredicates = new Set<(member: AgentPermissionModeMember) => boolean>();

  join(member: AgentPermissionModeMember): IDisposable {
    this.members.add(member);
    return toDisposable(() => {
      this.members.delete(member);
    });
  }

  pin(isPinned: (member: AgentPermissionModeMember) => boolean): IDisposable {
    this.pinPredicates.add(isPinned);
    return toDisposable(() => {
      this.pinPredicates.delete(isPinned);
    });
  }

  broadcast(mode: PermissionMode): void {
    for (const member of this.members) {
      let pinned = false;
      for (const isPinned of this.pinPredicates) {
        if (isPinned(member)) {
          pinned = true;
          break;
        }
      }
      if (!pinned) member.setMode(mode);
    }
  }
}

registerScopedService(
  LifecycleScope.Session,
  ISessionPermissionModeCoordinator,
  SessionPermissionModeCoordinator,
  ScopeActivation.OnScopeCreated,
  'permissionMode',
);
