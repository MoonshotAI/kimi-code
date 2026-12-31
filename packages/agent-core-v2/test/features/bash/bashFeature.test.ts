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
import { BashFeature } from '#/features/bash/bashFeature';
import { IBashParserService } from '#/features/bash/parser/bashParser';
import { IAgentShellCommandService } from '#/features/bash/shellCommand/shellCommand';
import { IBashTool } from '#/features/bash/tools/bash';
import { BashTool } from '#/features/bash/tools/bashTool';

const scopedTestServices: ScopedTestServices = {
  app: (add) => {
    add(IFeatureManager, new SyncDescriptor(FeatureManagerService, [[BashFeature]]), ScopeActivation.OnScopeCreated, 'feature');
  },
};

function collectionViewOf<T>(scope: Scope, token: CollectionToken<T>): CollectionView<T> {
  return (scope.instantiation as InstantiationService).fiberHost.collectionView(token);
}

describe('BashFeature — assembly (src/features/bash)', () => {
  it('is included in defaultFeatures and contributes bash parser, shell command, and Bash tool, retracting them on unprovide', async () => {
    expect(defaultFeatures).toContain(BashFeature);

    const host = createScopedTestHost([], scopedTestServices);
    await host.app.instantiation.cascade.whenIdle();
    const manager = host.app.accessor.get(IFeatureManager);
    expect(manager.units().map((unit) => unit.name)).toEqual(['bash']);

    expect(
      manager.contributedServices().map((entry) => ({ scope: entry.scope, id: String(entry.id) })),
    ).toEqual([
      { scope: LifecycleScope.App, id: String(IBashParserService) },
      { scope: LifecycleScope.Agent, id: String(IAgentShellCommandService) },
      { scope: LifecycleScope.Agent, id: String(IBashTool) },
    ]);

    const cascade = host.app.instantiation.cascade;
    expect(cascade.activationOf(IBashParserService)).toBe('eager');

    const toolView = collectionViewOf(host.app, AgentToolContribution);
    expect(toolView.items).toEqual([
      {
        id: IBashTool,
        ctor: BashTool,
        options: { name: 'Bash', domain: 'os/backends', requiredEnvironmentCapabilities: ['process'] },
      },
    ]);

    const agentUnits = collectionViewOf(host.app, ScopeUnits(LifecycleScope.Agent));
    expect(agentUnits.items.map((item) => item.name)).toEqual([
      `bash:${String(IAgentShellCommandService)}`,
      `bash:${String(IBashTool)}`,
    ]);

    await manager.unprovideUnit('bash');
    await host.app.instantiation.cascade.whenIdle();

    expect(manager.units()).toHaveLength(0);
    expect(manager.contributedServices()).toHaveLength(0);
    expect(toolView.items).toHaveLength(0);
    expect(agentUnits.items).toHaveLength(0);
    expect(cascade.activationOf(IBashParserService)).toBeUndefined();

    host.dispose();
  });
});
