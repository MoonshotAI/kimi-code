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
import { IFileService } from '#/features/files/app/fileService';
import { FilesFeature } from '#/features/files/filesFeature';
import { IGlobTool } from '#/features/files/tools/glob/glob';
import { GlobTool } from '#/features/files/tools/glob/globTool';
import { IGrepTool } from '#/features/files/tools/grep/grep';
import { GrepTool } from '#/features/files/tools/grep/grepTool';
import { IReadTool } from '#/features/files/tools/read/read';
import { ReadTool } from '#/features/files/tools/read/readTool';
import { IWriteTool } from '#/features/files/tools/write/write';
import { WriteTool } from '#/features/files/tools/write/writeTool';

const scopedTestServices: ScopedTestServices = {
  app: (add) => {
    add(IFeatureManager, new SyncDescriptor(FeatureManagerService, [[FilesFeature]]), ScopeActivation.OnScopeCreated, 'feature');
  },
};

function collectionViewOf<T>(scope: Scope, token: CollectionToken<T>): CollectionView<T> {
  return (scope.instantiation as InstantiationService).fiberHost.collectionView(token);
}

describe('FilesFeature — assembly (src/features/files)', () => {
  it('is included in defaultFeatures and contributes IFileService and file tools, retracting them on unprovide', async () => {
    expect(defaultFeatures).toContain(FilesFeature);

    const host = createScopedTestHost([], scopedTestServices);
    await host.app.instantiation.cascade.whenIdle();
    const manager = host.app.accessor.get(IFeatureManager);
    expect(manager.units().map((unit) => unit.name)).toEqual(['files']);

    expect(
      manager.contributedServices().map((entry) => ({ scope: entry.scope, id: String(entry.id) })),
    ).toEqual([
      { scope: LifecycleScope.App, id: String(IFileService) },
      { scope: LifecycleScope.Agent, id: String(IReadTool) },
      { scope: LifecycleScope.Agent, id: String(IWriteTool) },
      { scope: LifecycleScope.Agent, id: String(IGlobTool) },
      { scope: LifecycleScope.Agent, id: String(IGrepTool) },
    ]);

    const cascade = host.app.instantiation.cascade;
    expect(cascade.activationOf(IFileService)).toBe('eager');

    const toolView = collectionViewOf(host.app, AgentToolContribution);
    expect(toolView.items).toEqual([
      {
        id: IReadTool,
        ctor: ReadTool,
        options: { name: 'Read', domain: 'os/backends' },
      },
      {
        id: IWriteTool,
        ctor: WriteTool,
        options: { name: 'Write', domain: 'os/backends', requiredEnvironmentCapabilities: ['fs'] },
      },
      {
        id: IGlobTool,
        ctor: GlobTool,
        options: { name: 'Glob', domain: 'os/backends', requiredEnvironmentCapabilities: ['fs', 'process'] },
      },
      {
        id: IGrepTool,
        ctor: GrepTool,
        options: { name: 'Grep', domain: 'os/backends', requiredEnvironmentCapabilities: ['fs', 'process'] },
      },
    ]);

    const agentUnits = collectionViewOf(host.app, ScopeUnits(LifecycleScope.Agent));
    expect(agentUnits.items.map((item) => item.name)).toEqual([
      `files:${String(IReadTool)}`,
      `files:${String(IWriteTool)}`,
      `files:${String(IGlobTool)}`,
      `files:${String(IGrepTool)}`,
    ]);

    await manager.unprovideUnit('files');
    await host.app.instantiation.cascade.whenIdle();

    expect(manager.units()).toHaveLength(0);
    expect(manager.contributedServices()).toHaveLength(0);
    expect(toolView.items).toHaveLength(0);
    expect(agentUnits.items).toHaveLength(0);
    expect(cascade.activationOf(IFileService)).toBeUndefined();

    host.dispose();
  });
});
