import { ScopeActivation } from '#/_base/di/instantiation';
import type { ServicesAccessor } from '#/_base/di/instantiation';
import { AgentToolContribution } from '#/agent/toolRegistry/toolContribution';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IFlagService } from '#/app/flag/flag';
import { LifecycleScope } from '#/app/scopes';
import { Feature } from '#/features/feature';
import { registerFeature } from '#/features/featureRegistry';

import { TOWER_FLAG_ID, TOWER_WORKER_PROFILE } from './tower';
import { ITowerRateLimitService } from './towerRateLimit';
import { TowerRateLimitService } from './towerRateLimitService';
import { ITowerExecTool } from './sandbox/exec';
import { TowerExecTool } from './sandbox/execTool';
import { TOWER_WORKER_PROFILE_DEF } from './workerProfile';

export const TOWER_TOOL_CONTRIBUTIONS = [
  { id: ITowerExecTool, ctor: TowerExecTool, name: 'TowerExec' },
] as const;

function isTowerHostAgent(accessor: ServicesAccessor): boolean {
  return (
    accessor.get(IAgentScopeContext).agentId === 'main' ||
    accessor.get(IAgentLoopService).data().profileName === TOWER_WORKER_PROFILE
  );
}

export class TowerFeature extends Feature {
  static override readonly name = 'tower';

  constructor(@IFlagService flags: IFlagService) {
    super();
    if (!flags.enabled(TOWER_FLAG_ID)) return;
    assembledFlagServices.add(flags);
    this.onDispose(() => {
      assembledFlagServices.delete(flags);
    });
    this.contributeService(LifecycleScope.App, ITowerRateLimitService, TowerRateLimitService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeService(LifecycleScope.Agent, ITowerExecTool, TowerExecTool, {
      activation: ScopeActivation.OnDemand,
    });
    this.provide(AgentToolContribution, {
      id: ITowerExecTool,
      ctor: TowerExecTool,
      options: {
        name: 'TowerExec',
        domain: 'tower',
        when: isTowerHostAgent,
      },
    });
    this.contributeProfiles([TOWER_WORKER_PROFILE_DEF]);
  }
}

const assembledFlagServices = new WeakSet<IFlagService>();
let assembledOverrideForTests: boolean | undefined;

export function isTowerFeatureAssembled(flags: IFlagService): boolean {
  return assembledOverrideForTests ?? assembledFlagServices.has(flags);
}

export function _setTowerFeatureAssembledForTests(value: boolean | undefined): void {
  assembledOverrideForTests = value;
}

registerFeature(TowerFeature);
