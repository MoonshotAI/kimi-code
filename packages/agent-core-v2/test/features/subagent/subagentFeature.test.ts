import { describe, expect, it } from 'vitest';

import { type CollectionToken, type CollectionView } from '#/_base/di/collection';
import { SyncDescriptor } from '#/_base/di/descriptors';
import { ScopeActivation } from '#/_base/di/instantiation';
import { type InstantiationService } from '#/_base/di/instantiationService';
import { type Scope } from '#/_base/di/scope';
import { createScopedTestHost, type ScopedTestServices } from '#/_base/di/test';
import { AgentToolContribution } from '#/agent/toolRegistry/toolContribution';
import { IFeatureManager } from '#/app/feature/featureManager';
import { FeatureManagerService } from '#/app/feature/featureManagerService';
import { LifecycleScope } from '#/app/scopes';
import { IAgentSubagentModelsReminderService } from '#/features/subagent/agent/subagentModelsReminder';
import { ISubagentRolesReminder } from '#/features/subagent/agent/subagentRolesReminder';
import { ICloudSecondaryModelService } from '#/features/subagent/session/cloudSecondaryModel';
import { ISessionSubagentService } from '#/features/subagent/session/subagent';
import { ISessionSubagentScopeCacheService } from '#/features/subagent/session/subagentScopeCache';
import { SubagentFeature } from '#/features/subagent/subagentFeature';
import { ISubagentTool } from '#/features/subagent/tools/agent/agent';
import { SubagentTool } from '#/features/subagent/tools/agent/agentTool';

const scopedTestServices: ScopedTestServices = {
  app: (add) => {
    add(IFeatureManager, new SyncDescriptor(FeatureManagerService, [[SubagentFeature]]), ScopeActivation.OnScopeCreated, 'feature');
  },
};

function collectionViewOf<T>(scope: Scope, token: CollectionToken<T>): CollectionView<T> {
  return (scope.instantiation as InstantiationService).fiberHost.collectionView(token);
}

describe('SubagentFeature — assembly (src/features/subagent)', () => {
  it('contributes session, agent, and tool registrations and retracts them on unprovide', async () => {
    const host = createScopedTestHost([], scopedTestServices);
    const manager = host.app.accessor.get(IFeatureManager);
    expect(manager.units().map((unit) => unit.name)).toEqual(['subagent']);

    expect(
      manager.contributedServices().map((entry) => ({ scope: entry.scope, id: String(entry.id) })),
    ).toEqual([
      { scope: LifecycleScope.App, id: String(ICloudSecondaryModelService) },
      { scope: LifecycleScope.Session, id: String(ISessionSubagentService) },
      { scope: LifecycleScope.Session, id: String(ISessionSubagentScopeCacheService) },
      { scope: LifecycleScope.Agent, id: String(IAgentSubagentModelsReminderService) },
      { scope: LifecycleScope.Agent, id: String(ISubagentRolesReminder) },
      { scope: LifecycleScope.Agent, id: String(ISubagentTool) },
    ]);

    const toolView = collectionViewOf(host.app, AgentToolContribution);
    expect(toolView.items).toEqual([
      {
        id: ISubagentTool,
        ctor: SubagentTool,
        options: { name: 'Agent', domain: 'subagent', requiredEnvironmentCapabilities: ['process'] },
      },
    ]);

    await manager.unprovideUnit('subagent');
    await host.app.instantiation.cascade.whenIdle();

    expect(manager.units()).toHaveLength(0);
    expect(manager.contributedServices()).toHaveLength(0);
    expect(toolView.items).toHaveLength(0);

    host.dispose();
  });
});
