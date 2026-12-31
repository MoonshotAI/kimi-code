import { describe, expect, it } from 'vitest';

import { SyncDescriptor } from '#/_base/di/descriptors';
import { ScopeActivation } from '#/_base/di/instantiation';
import { createScopedTestHost, type ScopedTestServices } from '#/_base/di/test';
import { defaultFeatures } from '#/app/composition/defaultFeatures';
import { IFeatureManager } from '#/app/feature/featureManager';
import { FeatureManagerService } from '#/app/feature/featureManagerService';
import { LifecycleScope } from '#/app/scopes';
import { IRegionService } from '#/features/serviceRegion/serviceRegion';
import { ServiceRegionFeature } from '#/features/serviceRegion/serviceRegionFeature';

const scopedTestServices: ScopedTestServices = {
  app: (add) => {
    add(IFeatureManager, new SyncDescriptor(FeatureManagerService, [[ServiceRegionFeature]]), ScopeActivation.OnScopeCreated, 'feature');
  },
};

describe('ServiceRegionFeature — assembly (src/features/serviceRegion)', () => {
  it('is included in defaultFeatures and contributes an eager App-scope IRegionService', async () => {
    expect(defaultFeatures).toContain(ServiceRegionFeature);

    const host = createScopedTestHost([], scopedTestServices);
    await host.app.instantiation.cascade.whenIdle();
    const manager = host.app.accessor.get(IFeatureManager);
    expect(manager.units().map((unit) => unit.name)).toEqual(['serviceRegion']);

    expect(
      manager.contributedServices().map((entry) => ({ scope: entry.scope, id: String(entry.id) })),
    ).toEqual([{ scope: LifecycleScope.App, id: String(IRegionService) }]);

    const cascade = host.app.instantiation.cascade;
    expect(cascade.activationOf(IRegionService)).toBe('eager');

    await manager.unprovideUnit('serviceRegion');
    await host.app.instantiation.cascade.whenIdle();

    expect(manager.units()).toHaveLength(0);
    expect(manager.contributedServices()).toHaveLength(0);
    expect(cascade.activationOf(IRegionService)).toBeUndefined();

    host.dispose();
  });
});
