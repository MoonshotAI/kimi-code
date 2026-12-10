import { ScopeActivation } from '#/_base/di/instantiation';
import { LifecycleScope } from '#/app/scopes';
import { Feature } from '#/features/feature';
import { registerFeature } from '#/features/featureRegistry';

import { IAgentWorkdirMoveService } from './agent/workdirMove';
import { AgentWorkdirMoveService } from './agent/workdirMoveService';
import { IWorktreeService } from './app/worktree';
import { WorktreeService } from './app/worktreeService';

export class WorktreeFeature extends Feature {
  static override readonly name = 'worktree';

  constructor() {
    super();
    this.contributeService(LifecycleScope.App, IWorktreeService, WorktreeService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeAgentService(IAgentWorkdirMoveService, AgentWorkdirMoveService);
  }
}

registerFeature(WorktreeFeature);
