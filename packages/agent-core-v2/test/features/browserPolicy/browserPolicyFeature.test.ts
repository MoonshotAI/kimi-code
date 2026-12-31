import { describe, expect, it } from 'vitest';

import { SyncDescriptor } from '#/_base/di/descriptors';
import type { ServiceClassRecipe } from '#/_base/di/fiber';
import { ScopeActivation } from '#/_base/di/instantiation';
import { createScopedTestHost, type ScopedTestServices } from '#/_base/di/test';
import { defaultFeatures } from '#/app/composition/defaultFeatures';
import { IFeatureManager } from '#/app/feature/featureManager';
import { FeatureManagerService } from '#/app/feature/featureManagerService';
import { IKimiCodeClientConfigService } from '#/features/systemPrompt/clientConfig/kimiCodeClientConfig';
import { LifecycleScope } from '#/app/scopes';
import { BrowserPolicyFeature } from '#/features/browserPolicy/browserPolicyFeature';
import { ICloudBrowserPolicyService } from '#/features/browserPolicy/cloudBrowserPolicy';

const clientConfigsStub: IKimiCodeClientConfigService = {
  _serviceBrand: undefined,
  fetch: async () => {
    throw new Error('unused');
  },
  track: () => ({
    ready: Promise.resolve(),
    onDidChange: () => ({ dispose() {} }),
    get: async () => undefined,
    peek: () => undefined,
    refreshInBackground() {},
    dispose() {},
  }),
};

function featureServices(...features: ServiceClassRecipe[]): ScopedTestServices {
  return {
    app: (add) => {
      add(IFeatureManager, new SyncDescriptor(FeatureManagerService, [features]), ScopeActivation.OnScopeCreated, 'feature');
    },
  };
}

describe('BrowserPolicyFeature', () => {
  it('is registered in defaultFeatures', () => {
    expect(defaultFeatures).toContain(BrowserPolicyFeature);
  });

  it('contributes ICloudBrowserPolicyService at the App scope and retracts it on unload', async () => {
    const host = createScopedTestHost(
      [[IKimiCodeClientConfigService, clientConfigsStub]],
      featureServices(BrowserPolicyFeature),
    );
    const manager = host.app.accessor.get(IFeatureManager);
    expect(manager.units().map((unit) => unit.name)).toEqual(['browserPolicy']);
    expect(
      manager
        .contributedServices()
        .filter((entry) => entry.scope === LifecycleScope.App && entry.id === ICloudBrowserPolicyService),
    ).toHaveLength(1);

    const service = host.app.accessor.get(ICloudBrowserPolicyService);
    expect(service.browserPolicy()).toBeUndefined();
    expect(typeof service.onDidChange).toBe('function');
    await expect(service.ready).resolves.toBeUndefined();

    await manager.unprovideUnit('browserPolicy');
    await host.app.instantiation.cascade.whenIdle();
    expect(() => host.app.accessor.get(ICloudBrowserPolicyService)).toThrow();
    host.dispose();
  });
});
