import { describe, expect, it } from 'vitest';

import { type CollectionToken, type CollectionView } from '#/_base/di/collection';
import { SyncDescriptor } from '#/_base/di/descriptors';
import { ScopeUnits } from '#/_base/di/fiber';
import { ScopeActivation } from '#/_base/di/instantiation';
import { type InstantiationService } from '#/_base/di/instantiationService';
import { type Scope } from '#/_base/di/scope';
import { createScopedTestHost, type ScopedTestServices } from '#/_base/di/test';
import { AgentToolContribution } from '#/agent/toolRegistry/toolContribution';
import { IFeatureManager } from '#/app/feature/featureManager';
import { FeatureManagerService } from '#/app/feature/featureManagerService';
import { LifecycleScope } from '#/app/scopes';
import { IBuiltinSkillSource } from '#/features/skill/catalog/builtinSkillSource';
import { ISkillDiscovery } from '#/features/skill/catalog/skillDiscovery';
import { IUserFileSkillSource } from '#/features/skill/catalog/userFileSkillSource';
import { ISkillManager } from '#/features/skill/manager/skillManager';
import { ISessionSkillCatalog } from '#/features/skill/session/skillCatalog';
import { SkillFeature } from '#/features/skill/skillFeature';
import { IAgentSkillService } from '#/features/skill/skillService';
import { ISkillsCatalogReminderService } from '#/features/skill/skillsCatalogReminder';
import { ISkillTool } from '#/features/skill/tools/skill';
import { SkillTool } from '#/features/skill/tools/skillTool';

const scopedTestServices: ScopedTestServices = {
  app: (add) => {
    add(IFeatureManager, new SyncDescriptor(FeatureManagerService, [[SkillFeature]]), ScopeActivation.OnScopeCreated, 'feature');
  },
};

function collectionViewOf<T>(scope: Scope, token: CollectionToken<T>): CollectionView<T> {
  return (scope.instantiation as InstantiationService).fiberHost.collectionView(token);
}

describe('SkillFeature — assembly (src/features/skill)', () => {
  it('contributes app, session, agent, and tool registrations and retracts them on unprovide', async () => {
    const host = createScopedTestHost([], scopedTestServices);
    await host.app.instantiation.cascade.whenIdle();
    const manager = host.app.accessor.get(IFeatureManager);
    expect(manager.units().map((unit) => unit.name)).toEqual(['skill']);

    expect(
      manager.contributedServices().map((entry) => ({ scope: entry.scope, id: String(entry.id) })),
    ).toEqual([
      { scope: LifecycleScope.App, id: String(ISkillManager) },
      { scope: LifecycleScope.App, id: String(IBuiltinSkillSource) },
      { scope: LifecycleScope.App, id: String(IUserFileSkillSource) },
      { scope: LifecycleScope.App, id: String(ISkillDiscovery) },
      { scope: LifecycleScope.Session, id: String(ISessionSkillCatalog) },
      { scope: LifecycleScope.Agent, id: String(IAgentSkillService) },
      { scope: LifecycleScope.Agent, id: String(ISkillsCatalogReminderService) },
      { scope: LifecycleScope.Agent, id: String(ISkillTool) },
    ]);

    const cascade = host.app.instantiation.cascade;
    expect(cascade.activationOf(ISkillManager)).toBe('ondemand');
    expect(cascade.stateOf(ISkillManager)).toBe('Pending');
    for (const token of [IBuiltinSkillSource, IUserFileSkillSource, ISkillDiscovery]) {
      expect(cascade.activationOf(token)).toBe('eager');
    }

    const toolView = collectionViewOf(host.app, AgentToolContribution);
    expect(toolView.items).toEqual([
      {
        id: ISkillTool,
        ctor: SkillTool,
        options: { name: 'Skill', domain: 'skill' },
      },
    ]);

    const sessionUnits = collectionViewOf(host.app, ScopeUnits(LifecycleScope.Session));
    expect(sessionUnits.items.map((item) => item.name)).toEqual([
      `skill:${String(ISessionSkillCatalog)}`,
    ]);

    await manager.unprovideUnit('skill');
    await host.app.instantiation.cascade.whenIdle();

    expect(manager.units()).toHaveLength(0);
    expect(manager.contributedServices()).toHaveLength(0);
    expect(toolView.items).toHaveLength(0);
    expect(sessionUnits.items).toHaveLength(0);
    expect(cascade.activationOf(ISkillManager)).toBeUndefined();

    host.dispose();
  });
});
