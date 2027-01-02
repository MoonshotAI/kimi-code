import { describe, expect, it } from 'vitest';

import { type CollectionToken, type CollectionView } from '#/_base/di/collection';
import { SyncDescriptor } from '#/_base/di/descriptors';
import { ScopeUnits } from '#/_base/di/fiber';
import { ScopeActivation } from '#/_base/di/instantiation';
import { type InstantiationService } from '#/_base/di/instantiationService';
import { type Scope } from '#/_base/di/scope';
import { createScopedTestHost, type ScopedTestServices } from '#/_base/di/test';
import { Event } from '#/_base/event';
import { ILogService } from '#/_base/log/log';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigService } from '#/app/config/config';
import { IFeatureManager } from '#/app/feature/featureManager';
import { FeatureManagerService } from '#/app/feature/featureManagerService';
import { IManagedPolicyService } from '#/features/managedPolicy/managedPolicy';
import { IPluginService } from '#/features/plugin/app/plugin';
import { LifecycleScope } from '#/app/scopes';
import { ITelemetryService, noopTelemetryService } from '#/app/telemetry/telemetry';
import { IAgentExternalHooksService } from '#/features/externalHooks/agent/agentExternalHooks';
import { IExternalHooksRunnerService } from '#/features/externalHooks/app/externalHooksRunner';
import { ExternalHooksRunnerService } from '#/features/externalHooks/app/externalHooksRunnerService';
import { ExternalHooksFeature } from '#/features/externalHooks/externalHooksFeature';
import { ISessionExternalHooksService } from '#/features/externalHooks/session/sessionExternalHooks';
import { IHostProcessService } from '#/os/interface/hostProcess';

import { stubLog } from '../../_base/log/stubs';
import { stubBootstrap } from '../../app/bootstrap/stubs';

const scopedTestServices: ScopedTestServices = {
  app: (add) => {
    add(IFeatureManager, new SyncDescriptor(FeatureManagerService, [[ExternalHooksFeature]]), ScopeActivation.OnScopeCreated, 'feature');
  },
};

function collectionViewOf<T>(scope: Scope, token: CollectionToken<T>): CollectionView<T> {
  return (scope.instantiation as InstantiationService).fiberHost.collectionView(token);
}

describe('ExternalHooksFeature — assembly (src/features/externalHooks)', () => {
  it('assembles the feature and retracts all contributions on unprovide', async () => {
    const host = createScopedTestHost([
      [IBootstrapService, stubBootstrap()],
      [ILogService, stubLog()],
      [
        IConfigService,
        { _serviceBrand: undefined, ready: Promise.resolve(), get: () => undefined },
      ],
      [
        IPluginService,
        { _serviceBrand: undefined, enabledHooks: async () => [], onDidReload: Event.None },
      ],
      [
        IManagedPolicyService,
        { _serviceBrand: undefined, ready: Promise.resolve(), onDidReload: Event.None, managedHooks: [] },
      ],
      [IHostProcessService, { _serviceBrand: undefined }],
      [ITelemetryService, noopTelemetryService],
    ], scopedTestServices);
    const manager = host.app.accessor.get(IFeatureManager);
    expect(manager.units().map((unit) => unit.name)).toContain('externalHooks');

    const runner = host.app.accessor.get(IExternalHooksRunnerService);
    expect(runner).toBeInstanceOf(ExternalHooksRunnerService);

    const sessionUnits = collectionViewOf(host.app, ScopeUnits(LifecycleScope.Session));
    expect(sessionUnits.items.map((item) => item.name)).toEqual([
      `externalHooks:${String(ISessionExternalHooksService)}`,
    ]);
    const agentUnits = collectionViewOf(host.app, ScopeUnits(LifecycleScope.Agent));
    expect(agentUnits.items.map((item) => item.name)).toEqual([
      `externalHooks:${String(IAgentExternalHooksService)}`,
    ]);

    await manager.unprovideUnit('externalHooks');
    await host.app.instantiation.cascade.whenIdle();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(manager.units()).toHaveLength(0);
    expect(() => host.app.accessor.get(IExternalHooksRunnerService)).toThrow();
    expect(sessionUnits.items).toHaveLength(0);
    expect(agentUnits.items).toHaveLength(0);

    host.dispose();
  });
});
