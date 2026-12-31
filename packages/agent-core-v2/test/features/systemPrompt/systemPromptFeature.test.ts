import { describe, expect, it } from 'vitest';

import { SyncDescriptor } from '#/_base/di/descriptors';
import { ScopeActivation } from '#/_base/di/instantiation';
import { createScopedTestHost, type ScopedTestServices } from '#/_base/di/test';
import { defaultFeatures } from '#/app/composition/defaultFeatures';
import { IFeatureManager } from '#/app/feature/featureManager';
import { FeatureManagerService } from '#/app/feature/featureManagerService';
import { LifecycleScope } from '#/app/scopes';
import { IBusinessSystemPromptService } from '#/features/systemPrompt/business/businessSystemPrompt';
import { IKimiCodeClientConfigService } from '#/features/systemPrompt/clientConfig/kimiCodeClientConfig';
import { IModelSystemPromptService } from '#/features/systemPrompt/model/modelSystemPrompt';
import { SystemPromptFeature } from '#/features/systemPrompt/systemPromptFeature';

const scopedTestServices: ScopedTestServices = {
  app: (add) => {
    add(IFeatureManager, new SyncDescriptor(FeatureManagerService, [[SystemPromptFeature]]), ScopeActivation.OnScopeCreated, 'feature');
  },
};

describe('SystemPromptFeature — assembly (src/features/systemPrompt)', () => {
  it('is included in defaultFeatures and contributes eager App-scope services, retracted on unprovide', async () => {
    expect(defaultFeatures).toContain(SystemPromptFeature);

    const host = createScopedTestHost([], scopedTestServices);
    await host.app.instantiation.cascade.whenIdle();
    const manager = host.app.accessor.get(IFeatureManager);
    expect(manager.units().map((unit) => unit.name)).toEqual(['systemPrompt']);

    const services = [
      IKimiCodeClientConfigService,
      IBusinessSystemPromptService,
      IModelSystemPromptService,
    ];
    expect(
      manager.contributedServices().map((entry) => ({ scope: entry.scope, id: String(entry.id) })),
    ).toEqual(services.map((id) => ({ scope: LifecycleScope.App, id: String(id) })));

    const cascade = host.app.instantiation.cascade;
    for (const id of services) {
      expect(cascade.activationOf(id)).toBe('eager');
    }

    await manager.unprovideUnit('systemPrompt');
    await host.app.instantiation.cascade.whenIdle();

    expect(manager.units()).toHaveLength(0);
    expect(manager.contributedServices()).toHaveLength(0);
    for (const id of services) {
      expect(cascade.activationOf(id)).toBeUndefined();
    }

    host.dispose();
  });
});
