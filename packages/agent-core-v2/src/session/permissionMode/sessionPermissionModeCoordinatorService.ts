import { Disposable, type IDisposable, toDisposable } from '#/_base/di/lifecycle';
import type { PermissionMode } from '#/agent/permissionPolicy/types';
import {
  type AgentPermissionModeConstraint,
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
  private readonly constraintResolvers = new Set<
    (member: AgentPermissionModeMember) => AgentPermissionModeConstraint | undefined
  >();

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

  constrain(
    resolver: (member: AgentPermissionModeMember) => AgentPermissionModeConstraint | undefined,
  ): IDisposable {
    this.constraintResolvers.add(resolver);
    return toDisposable(() => {
      this.constraintResolvers.delete(resolver);
    });
  }

  constraintFor(member: AgentPermissionModeMember): AgentPermissionModeConstraint | undefined {
    let allowed: PermissionMode[] | undefined;
    let fallbackMode: PermissionMode | undefined;
    let reason: string | undefined;
    for (const resolve of this.constraintResolvers) {
      const next = resolve(member);
      if (next === undefined) continue;
      if (next.allowedModes !== undefined) {
        allowed =
          allowed === undefined
            ? [...next.allowedModes]
            : allowed.filter((mode) => next.allowedModes!.includes(mode));
      }
      if (next.fallbackMode !== undefined) fallbackMode = next.fallbackMode;
      if (next.reason !== undefined) reason = next.reason;
    }
    if (allowed === undefined && fallbackMode === undefined) return undefined;
    return {
      ...(allowed === undefined ? {} : { allowedModes: allowed }),
      ...(fallbackMode === undefined ? {} : { fallbackMode }),
      ...(reason === undefined ? {} : { reason }),
    };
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
