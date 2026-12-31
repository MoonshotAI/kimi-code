import { describe, expect, it } from 'vitest';

import { SyncDescriptor } from '#/_base/di/descriptors';
import { ScopeUnits } from '#/_base/di/fiber';
import { ScopeActivation, type ServiceIdentifier } from '#/_base/di/instantiation';
import { type InstantiationService } from '#/_base/di/instantiationService';
import { createScopedTestHost, type ScopedTestServices } from '#/_base/di/test';
import { ILogService } from '#/_base/log/log';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { defaultFeatures } from '#/app/composition/defaultFeatures';
import { IConfigRegistry } from '#/app/config/config';
import { ConfigRegistry } from '#/app/config/configService';
import { IFeatureManager } from '#/app/feature/featureManager';
import { FeatureManagerService } from '#/app/feature/featureManagerService';
import { LifecycleScope } from '#/app/scopes';
import {
  IManagedPolicyOptions,
  IManagedPolicyService,
} from '#/features/managedPolicy/managedPolicy';
import {
  DefaultManagedPolicyOptions,
  ManagedPolicyService,
} from '#/features/managedPolicy/managedPolicyService';
import { ManagedPolicyFeature } from '#/features/managedPolicy/managedPolicyFeature';
import { IManagedPolicyTrustChecker } from '#/features/managedPolicy/trust';
import { IProjectTrustStore } from '#/features/managedPolicy/trust/projectTrustStore';

import { stubLog } from '../../_base/log/stubs';
import { stubBootstrap } from '../../app/bootstrap/stubs';

const scopedTestServices: ScopedTestServices = {
  app: (add) => {
    add(
      IFeatureManager,
      new SyncDescriptor(FeatureManagerService, [[ManagedPolicyFeature]]),
      ScopeActivation.OnScopeCreated,
      'feature',
    );
  },
};

const appTokens: readonly ServiceIdentifier<unknown>[] = [
  IProjectTrustStore,
  IManagedPolicyTrustChecker,
  IManagedPolicyOptions,
  IManagedPolicyService,
];

describe('ManagedPolicyFeature — assembly (src/features/managedPolicy)', () => {
  it('is included in defaultFeatures and contributes eager App-scope services and retracts them on unprovide', async () => {
    expect(defaultFeatures).toContain(ManagedPolicyFeature);

    const host = createScopedTestHost([], scopedTestServices);
    await host.app.instantiation.cascade.whenIdle();
    const manager = host.app.accessor.get(IFeatureManager);
    expect(manager.units().map((unit) => unit.name)).toEqual(['managedPolicy']);

    expect(
      manager.contributedServices().map((entry) => ({ scope: entry.scope, id: String(entry.id) })),
    ).toEqual(appTokens.map((id) => ({ scope: LifecycleScope.App, id: String(id) })));

    const appUnits = (host.app.instantiation as InstantiationService).fiberHost.collectionView(
      ScopeUnits(LifecycleScope.App),
    );
    expect(appUnits.items.map((item) => item.name)).toEqual(
      appTokens.map((id) => `managedPolicy:${String(id)}`),
    );

    const cascade = host.app.instantiation.cascade;
    for (const token of appTokens) {
      expect(cascade.activationOf(token)).toBe('eager');
    }
    expect(host.app.accessor.get(IManagedPolicyOptions)).toBeInstanceOf(DefaultManagedPolicyOptions);

    await manager.unprovideUnit('managedPolicy');
    await host.app.instantiation.cascade.whenIdle();

    expect(manager.units()).toHaveLength(0);
    expect(manager.contributedServices()).toHaveLength(0);
    expect(appUnits.items).toHaveLength(0);
    for (const token of appTokens) {
      expect(cascade.activationOf(token)).toBeUndefined();
    }

    host.dispose();
  });

  it('respects a host-provided IManagedPolicyOptions seed override', async () => {
    const options: IManagedPolicyOptions = {
      _serviceBrand: undefined,
      rootDir: '/nonexistent/managed-policy-seed',
    };
    const host = createScopedTestHost(
      [
        [IBootstrapService, stubBootstrap()],
        [IConfigRegistry, new ConfigRegistry()],
        [ILogService, stubLog()],
        [IManagedPolicyOptions, options],
      ],
      scopedTestServices,
    );
    await host.app.instantiation.cascade.whenIdle();

    expect(host.app.accessor.get(IManagedPolicyOptions)).toBe(options);
    const policy = host.app.accessor.get(IManagedPolicyService);
    expect(policy).toBeInstanceOf(ManagedPolicyService);
    expect(policy.rootDir).toBe('/nonexistent/managed-policy-seed');
    expect(policy.active).toBe(false);

    host.dispose();
  });
});
