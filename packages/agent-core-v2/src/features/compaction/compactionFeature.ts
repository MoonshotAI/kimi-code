import { ScopeActivation } from '#/_base/di/instantiation';
import { Feature } from '#/features/feature';

import { IAgentFullCompactionService } from './fullCompaction';
import { AgentFullCompactionService } from './fullCompactionService';

export class CompactionFeature extends Feature {
  static override readonly name = 'compaction';

  constructor() {
    super();
    this.contributeAgentService(IAgentFullCompactionService, AgentFullCompactionService, {
      activation: ScopeActivation.OnScopeCreated,
    });
  }
}
