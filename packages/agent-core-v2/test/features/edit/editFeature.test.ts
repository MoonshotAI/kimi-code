import { describe, expect, it } from 'vitest';

import { type CollectionToken, type CollectionView } from '#/_base/di/collection';
import { SyncDescriptor } from '#/_base/di/descriptors';
import { ScopeUnits } from '#/_base/di/fiber';
import { ScopeActivation } from '#/_base/di/instantiation';
import { type InstantiationService } from '#/_base/di/instantiationService';
import { type Scope } from '#/_base/di/scope';
import { createScopedTestHost, type ScopedTestServices } from '#/_base/di/test';
import { AgentToolContribution } from '#/agent/toolRegistry/toolContribution';
import { defaultFeatures } from '#/app/composition/defaultFeatures';
import { IFeatureManager } from '#/app/feature/featureManager';
import { FeatureManagerService } from '#/app/feature/featureManagerService';
import { LifecycleScope } from '#/app/scopes';
import { IFileEditService } from '#/features/edit/app/fileEdit';
import { EditFeature } from '#/features/edit/editFeature';
import { IEditTool } from '#/features/edit/tools/edit';
import { EditTool } from '#/features/edit/tools/editTool';

const scopedTestServices: ScopedTestServices = {
  app: (add) => {
    add(IFeatureManager, new SyncDescriptor(FeatureManagerService, [[EditFeature]]), ScopeActivation.OnScopeCreated, 'feature');
  },
};

function collectionViewOf<T>(scope: Scope, token: CollectionToken<T>): CollectionView<T> {
  return (scope.instantiation as InstantiationService).fiberHost.collectionView(token);
}

describe('EditFeature — assembly (src/features/edit)', () => {
  it('is included in defaultFeatures and contributes IFileEditService and Edit, retracting them on unprovide', async () => {
    expect(defaultFeatures).toContain(EditFeature);

    const host = createScopedTestHost([], scopedTestServices);
    await host.app.instantiation.cascade.whenIdle();
    const manager = host.app.accessor.get(IFeatureManager);
    expect(manager.units().map((unit) => unit.name)).toEqual(['edit']);

    expect(
      manager.contributedServices().map((entry) => ({ scope: entry.scope, id: String(entry.id) })),
    ).toEqual([
      { scope: LifecycleScope.App, id: String(IFileEditService) },
      { scope: LifecycleScope.Agent, id: String(IEditTool) },
    ]);

    const cascade = host.app.instantiation.cascade;
    expect(cascade.activationOf(IFileEditService)).toBe('eager');

    const toolView = collectionViewOf(host.app, AgentToolContribution);
    expect(toolView.items).toEqual([
      {
        id: IEditTool,
        ctor: EditTool,
        options: { name: 'Edit', domain: 'edit', requiredEnvironmentCapabilities: ['fs'] },
      },
    ]);

    const agentUnits = collectionViewOf(host.app, ScopeUnits(LifecycleScope.Agent));
    expect(agentUnits.items.map((item) => item.name)).toEqual([`edit:${String(IEditTool)}`]);

    await manager.unprovideUnit('edit');
    await host.app.instantiation.cascade.whenIdle();

    expect(manager.units()).toHaveLength(0);
    expect(manager.contributedServices()).toHaveLength(0);
    expect(toolView.items).toHaveLength(0);
    expect(agentUnits.items).toHaveLength(0);
    expect(cascade.activationOf(IFileEditService)).toBeUndefined();

    host.dispose();
  });
});
