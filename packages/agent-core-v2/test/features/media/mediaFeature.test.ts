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
import { IImageLimitsService } from '#/features/media/imageLimits';
import { MediaFeature } from '#/features/media/mediaFeature';
import { IAgentMediaResolverService } from '#/features/media/mediaResolver';
import { IAgentMediaToolsRegistrar } from '#/features/media/mediaTools';
import { IAgentReadMediaModeService } from '#/features/media/readMediaMode';
import { ISessionMediaStore } from '#/features/media/sessionMediaStore';

const scopedTestServices: ScopedTestServices = {
  app: (add) => {
    add(IFeatureManager, new SyncDescriptor(FeatureManagerService, [[MediaFeature]]), ScopeActivation.OnScopeCreated, 'feature');
  },
};

function collectionViewOf<T>(scope: Scope, token: CollectionToken<T>): CollectionView<T> {
  return (scope.instantiation as InstantiationService).fiberHost.collectionView(token);
}

describe('MediaFeature — assembly (src/features/media)', () => {
  it('is included in defaultFeatures and contributes app, session, and agent registrations', async () => {
    expect(defaultFeatures).toContain(MediaFeature);

    const host = createScopedTestHost([], scopedTestServices);
    await host.app.instantiation.cascade.whenIdle();
    const manager = host.app.accessor.get(IFeatureManager);
    expect(manager.units().map((unit) => unit.name)).toEqual(['media']);

    expect(
      manager.contributedServices().map((entry) => ({ scope: entry.scope, id: String(entry.id) })),
    ).toEqual([
      { scope: LifecycleScope.App, id: String(IImageLimitsService) },
      { scope: LifecycleScope.Session, id: String(ISessionMediaStore) },
      { scope: LifecycleScope.Agent, id: String(IAgentReadMediaModeService) },
      { scope: LifecycleScope.Agent, id: String(IAgentMediaToolsRegistrar) },
      { scope: LifecycleScope.Agent, id: String(IAgentMediaResolverService) },
    ]);

    const cascade = host.app.instantiation.cascade;
    expect(cascade.activationOf(IImageLimitsService)).toBe('ondemand');
    expect(cascade.stateOf(IImageLimitsService)).toBe('Pending');

    const sessionUnits = collectionViewOf(host.app, ScopeUnits(LifecycleScope.Session));
    expect(sessionUnits.items.map((item) => item.name)).toEqual([
      `media:${String(ISessionMediaStore)}`,
    ]);
    const agentUnits = collectionViewOf(host.app, ScopeUnits(LifecycleScope.Agent));
    expect(agentUnits.items.map((item) => item.name)).toEqual([
      `media:${String(IAgentReadMediaModeService)}`,
      `media:${String(IAgentMediaToolsRegistrar)}`,
      `media:${String(IAgentMediaResolverService)}`,
    ]);

    await manager.unprovideUnit('media');
    await host.app.instantiation.cascade.whenIdle();

    expect(manager.units()).toHaveLength(0);
    expect(manager.contributedServices()).toHaveLength(0);
    expect(sessionUnits.items).toHaveLength(0);
    expect(agentUnits.items).toHaveLength(0);
    expect(cascade.activationOf(IImageLimitsService)).toBeUndefined();

    host.dispose();
  });
});
