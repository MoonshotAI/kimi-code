import { describe, expect, it } from 'vitest';

import { type CollectionToken, type CollectionView } from '#/_base/di/collection';
import { SyncDescriptor } from '#/_base/di/descriptors';
import { ScopeUnits } from '#/_base/di/fiber';
import { ScopeActivation } from '#/_base/di/instantiation';
import { type InstantiationService } from '#/_base/di/instantiationService';
import { type Scope } from '#/_base/di/scope';
import { createScopedTestHost, type ScopedTestServices } from '#/_base/di/test';
import { defaultFeatures } from '#/app/composition/defaultFeatures';
import { IFeatureManager } from '#/app/feature/featureManager';
import { FeatureManagerService } from '#/app/feature/featureManagerService';
import { LifecycleScope } from '#/app/scopes';
import { IAgentProfileService } from '#/features/agentProfile/agent/profile';
import { AgentProfileFeature } from '#/features/agentProfile/agentProfileFeature';
import { IAgentAgentsMdReminderService } from '#/features/agentProfile/agentsMdReminder/agentsMdReminder';
import { IAgentProfileRegistry } from '#/features/agentProfile/catalog/agentProfileRegistry';
import { IBuiltinAgentProfileLoader } from '#/features/agentProfile/catalog/builtinAgentProfileLoader';
import { IAgentChangeNotifierService } from '#/features/agentProfile/changeNotifier/changeNotifier';
import { IAgentCommandService } from '#/features/agentProfile/command/agentCommand';
import { IAgentIdentity } from '#/features/agentProfile/identity/agentIdentity';
import { ISessionAgentProfileCatalog } from '#/features/agentProfile/session/sessionAgentProfileCatalog';

const scopedTestServices: ScopedTestServices = {
  app: (add) => {
    add(IFeatureManager, new SyncDescriptor(FeatureManagerService, [[AgentProfileFeature]]), ScopeActivation.OnScopeCreated, 'feature');
  },
};

function collectionViewOf<T>(scope: Scope, token: CollectionToken<T>): CollectionView<T> {
  return (scope.instantiation as InstantiationService).fiberHost.collectionView(token);
}

describe('AgentProfileFeature — assembly (src/features/agentProfile)', () => {
  it('is included in defaultFeatures and contributes eager app, session, and agent registrations', async () => {
    expect(defaultFeatures).toContain(AgentProfileFeature);

    const host = createScopedTestHost([], scopedTestServices);
    await host.app.instantiation.cascade.whenIdle();
    const manager = host.app.accessor.get(IFeatureManager);
    expect(manager.units().map((unit) => unit.name)).toEqual(['agentProfile']);

    expect(
      manager.contributedServices().map((entry) => ({ scope: entry.scope, id: String(entry.id) })),
    ).toEqual([
      { scope: LifecycleScope.App, id: String(IAgentIdentity) },
      { scope: LifecycleScope.App, id: String(IAgentProfileRegistry) },
      { scope: LifecycleScope.App, id: String(IBuiltinAgentProfileLoader) },
      { scope: LifecycleScope.Session, id: String(ISessionAgentProfileCatalog) },
      { scope: LifecycleScope.Agent, id: String(IAgentCommandService) },
      { scope: LifecycleScope.Agent, id: String(IAgentAgentsMdReminderService) },
      { scope: LifecycleScope.Agent, id: String(IAgentChangeNotifierService) },
      { scope: LifecycleScope.Agent, id: String(IAgentProfileService) },
    ]);

    const cascade = host.app.instantiation.cascade;
    for (const token of [IAgentIdentity, IAgentProfileRegistry, IBuiltinAgentProfileLoader]) {
      expect(cascade.activationOf(token)).toBe('eager');
    }

    const appUnits = collectionViewOf(host.app, ScopeUnits(LifecycleScope.App));
    expect(appUnits.items.map((item) => item.name)).toEqual([
      `agentProfile:${String(IAgentIdentity)}`,
      `agentProfile:${String(IAgentProfileRegistry)}`,
      `agentProfile:${String(IBuiltinAgentProfileLoader)}`,
    ]);
    const sessionUnits = collectionViewOf(host.app, ScopeUnits(LifecycleScope.Session));
    expect(sessionUnits.items.map((item) => item.name)).toEqual([
      `agentProfile:${String(ISessionAgentProfileCatalog)}`,
    ]);
    const agentUnits = collectionViewOf(host.app, ScopeUnits(LifecycleScope.Agent));
    expect(agentUnits.items.map((item) => item.name)).toEqual([
      `agentProfile:${String(IAgentCommandService)}`,
      `agentProfile:${String(IAgentAgentsMdReminderService)}`,
      `agentProfile:${String(IAgentChangeNotifierService)}`,
      `agentProfile:${String(IAgentProfileService)}`,
    ]);

    await manager.unprovideUnit('agentProfile');
    await host.app.instantiation.cascade.whenIdle();

    expect(manager.units()).toHaveLength(0);
    expect(manager.contributedServices()).toHaveLength(0);
    expect(appUnits.items).toHaveLength(0);
    expect(sessionUnits.items).toHaveLength(0);
    expect(agentUnits.items).toHaveLength(0);
    for (const token of [IAgentIdentity, IAgentProfileRegistry, IBuiltinAgentProfileLoader]) {
      expect(cascade.activationOf(token)).toBeUndefined();
    }

    host.dispose();
  });
});
