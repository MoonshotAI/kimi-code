import { describe, expect, it } from 'vitest';

import { type CollectionToken, type CollectionView } from '#/_base/di/collection';
import { SyncDescriptor } from '#/_base/di/descriptors';
import { ScopeUnits } from '#/_base/di/fiber';
import { ScopeActivation, type ServiceIdentifier } from '#/_base/di/instantiation';
import { type InstantiationService } from '#/_base/di/instantiationService';
import { type Scope } from '#/_base/di/scope';
import { createScopedTestHost, type ScopedTestServices } from '#/_base/di/test';
import { Event } from '#/_base/event';
import { defaultFeatures } from '#/app/composition/defaultFeatures';
import { IFeatureManager } from '#/app/feature/featureManager';
import { FeatureManagerService } from '#/app/feature/featureManagerService';
import { LifecycleScope } from '#/app/scopes';
import { IAgentModeMutexService } from '#/features/permission/agent/modeMutex/modeMutex';
import { IAgentPermissionGate } from '#/features/permission/agent/permissionGate/permissionGate';
import { IAgentPermissionModeService } from '#/features/permission/agent/permissionMode/permissionMode';
import { IAgentPermissionPolicyService } from '#/features/permission/agent/permissionPolicy/permissionPolicy';
import { IAgentPermissionRulesService } from '#/features/permission/agent/permissionRules/permissionRules';
import { IProjectPermissionRulesService } from '#/features/permission/agent/permissionRules/projectPermissionRules';
import { IAgentToolApprovalService } from '#/features/permission/agent/toolApproval/toolApproval';
import { IAgentToolPolicyService } from '#/features/permission/agent/toolPolicy/toolPolicy';
import { PermissionFeature } from '#/features/permission/permissionFeature';
import { ISessionPermissionModeCoordinator } from '#/features/permission/session/permissionMode/sessionPermissionModeCoordinator';
import { ISessionToolPolicy } from '#/features/permission/session/sessionToolPolicy/sessionToolPolicy';
import {
  ISessionToolPolicyGate,
  sessionToolPolicyGateSeed,
} from '#/features/permission/session/sessionToolPolicyGate/sessionToolPolicyGate';
import { IAgentTowerService } from '#/features/tower/tower';

const scopedTestServices: ScopedTestServices = {
  app: (add) => {
    add(
      IFeatureManager,
      new SyncDescriptor(FeatureManagerService, [[PermissionFeature]]),
      ScopeActivation.OnScopeCreated,
      'feature',
    );
  },
};

const sessionTokens: readonly ServiceIdentifier<unknown>[] = [
  ISessionToolPolicy,
  ISessionPermissionModeCoordinator,
  ISessionToolPolicyGate,
  IProjectPermissionRulesService,
];

const agentTokens: readonly ServiceIdentifier<unknown>[] = [
  IAgentPermissionGate,
  IAgentToolApprovalService,
  IAgentModeMutexService,
  IAgentTowerService,
  IAgentToolPolicyService,
  IAgentPermissionModeService,
  IAgentPermissionPolicyService,
  IAgentPermissionRulesService,
];

function collectionViewOf<T>(scope: Scope, token: CollectionToken<T>): CollectionView<T> {
  return (scope.instantiation as InstantiationService).fiberHost.collectionView(token);
}

describe('PermissionFeature — assembly (src/features/permission)', () => {
  it('is included in defaultFeatures and contributes eager session and agent services, including the always-on tower service', async () => {
    expect(defaultFeatures).toContain(PermissionFeature);

    const host = createScopedTestHost([], scopedTestServices);
    await host.app.instantiation.cascade.whenIdle();
    const manager = host.app.accessor.get(IFeatureManager);
    expect(manager.units().map((unit) => unit.name)).toEqual(['permission']);

    expect(
      manager.contributedServices().map((entry) => ({ scope: entry.scope, id: String(entry.id) })),
    ).toEqual([
      ...sessionTokens.map((id) => ({ scope: LifecycleScope.Session, id: String(id) })),
      ...agentTokens.map((id) => ({ scope: LifecycleScope.Agent, id: String(id) })),
    ]);

    const sessionUnits = collectionViewOf(host.app, ScopeUnits(LifecycleScope.Session));
    expect(sessionUnits.items.map((item) => item.name)).toEqual(
      sessionTokens.map((id) => `permission:${String(id)}`),
    );
    const agentUnits = collectionViewOf(host.app, ScopeUnits(LifecycleScope.Agent));
    expect(agentUnits.items.map((item) => item.name)).toEqual(
      agentTokens.map((id) => `permission:${String(id)}`),
    );

    const session = host.child(LifecycleScope.Session, 'session-1');
    const agent = host.childOf(session, LifecycleScope.Agent, 'agent-1');
    for (const token of sessionTokens) {
      expect(session.instantiation.cascade.activationOf(token)).toBe('eager');
    }
    for (const token of agentTokens) {
      expect(agent.instantiation.cascade.activationOf(token)).toBe('eager');
    }
    expect(session.accessor.get(ISessionToolPolicyGate).disabledTools).toEqual([]);

    await manager.unprovideUnit('permission');
    await host.app.instantiation.cascade.whenIdle();
    await session.instantiation.cascade.whenIdle();
    await agent.instantiation.cascade.whenIdle();

    expect(manager.units()).toHaveLength(0);
    expect(manager.contributedServices()).toHaveLength(0);
    expect(sessionUnits.items).toHaveLength(0);
    expect(agentUnits.items).toHaveLength(0);
    for (const token of sessionTokens) {
      expect(session.instantiation.cascade.activationOf(token)).toBeUndefined();
    }
    for (const token of agentTokens) {
      expect(agent.instantiation.cascade.activationOf(token)).toBeUndefined();
    }

    host.dispose();
  });

  it('respects a host-provided sessionToolPolicyGateSeed override', async () => {
    const host = createScopedTestHost([], scopedTestServices);
    await host.app.instantiation.cascade.whenIdle();

    const gate: ISessionToolPolicyGate = {
      _serviceBrand: undefined,
      disabledTools: ['Bash'],
      onDidChange: Event.None as Event<void>,
    };
    const session = host.child(LifecycleScope.Session, 'session-seeded', sessionToolPolicyGateSeed(gate));
    await session.instantiation.cascade.whenIdle();

    expect(session.accessor.get(ISessionToolPolicyGate)).toBe(gate);
    expect(session.accessor.get(ISessionToolPolicyGate).disabledTools).toEqual(['Bash']);

    host.dispose();
  });
});
