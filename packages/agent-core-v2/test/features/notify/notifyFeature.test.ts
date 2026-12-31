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
import { NotifyFeature } from '#/features/notify/notifyFeature';
import { IAgentNotifyUserNudgeService } from '#/features/notify/notifyUserNudgeService';
import { ISessionNotify } from '#/features/notify/sessionNotify';
import { INotifyUserTool, NOTIFY_USER_TOOL_NAME } from '#/features/notify/tools/notify-user/notify-user';
import { NotifyUserTool } from '#/features/notify/tools/notify-user/notifyUserTool';

const scopedTestServices: ScopedTestServices = {
  app: (add) => {
    add(IFeatureManager, new SyncDescriptor(FeatureManagerService, [[NotifyFeature]]), ScopeActivation.OnScopeCreated, 'feature');
  },
};

function collectionViewOf<T>(scope: Scope, token: CollectionToken<T>): CollectionView<T> {
  return (scope.instantiation as InstantiationService).fiberHost.collectionView(token);
}

describe('NotifyFeature — assembly (src/features/notify)', () => {
  it('contributes session, agent, and tool registrations and retracts them on unprovide', async () => {
    const host = createScopedTestHost([], scopedTestServices);
    const manager = host.app.accessor.get(IFeatureManager);
    expect(manager.units().map((unit) => unit.name)).toEqual(['notify']);

    expect(
      manager.contributedServices().map((entry) => ({ scope: entry.scope, id: String(entry.id) })),
    ).toEqual([
      { scope: LifecycleScope.Session, id: String(ISessionNotify) },
      { scope: LifecycleScope.Agent, id: String(INotifyUserTool) },
      { scope: LifecycleScope.Agent, id: String(IAgentNotifyUserNudgeService) },
    ]);

    const sessionUnits = collectionViewOf(host.app, ScopeUnits(LifecycleScope.Session));
    expect(sessionUnits.items.map((item) => item.name)).toEqual([
      `notify:${String(ISessionNotify)}`,
    ]);

    const toolView = collectionViewOf(host.app, AgentToolContribution);
    expect(toolView.items).toEqual([
      {
        id: INotifyUserTool,
        ctor: NotifyUserTool,
        options: {
          name: NOTIFY_USER_TOOL_NAME,
          domain: 'notify',
          when: expect.any(Function),
        },
      },
    ]);

    await manager.unprovideUnit('notify');
    await host.app.instantiation.cascade.whenIdle();

    expect(manager.units()).toHaveLength(0);
    expect(manager.contributedServices()).toHaveLength(0);
    expect(toolView.items).toHaveLength(0);
    expect(sessionUnits.items).toHaveLength(0);

    host.dispose();
  });
});
