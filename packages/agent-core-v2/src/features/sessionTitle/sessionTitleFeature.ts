import { ScopeActivation } from '#/_base/di/instantiation';
import { LifecycleScope } from '#/app/scopes';
import { Feature } from '#/features/feature';
import { registerFeature } from '#/features/featureRegistry';

import { IAgentTitlePromptSource } from './agentTitlePromptSource';
import { AgentTitlePromptSourceService } from './agentTitlePromptSourceService';
import { ISessionTitleService } from './sessionTitle';
import { SessionTitleService } from './sessionTitleService';

export class SessionTitleFeature extends Feature {
  static override readonly name = 'sessionTitle';

  constructor() {
    super();
    this.contributeService(LifecycleScope.Session, ISessionTitleService, SessionTitleService);
    this.contributeAgentService(IAgentTitlePromptSource, AgentTitlePromptSourceService, {
      activation: ScopeActivation.OnScopeCreated,
    });
  }
}

registerFeature(SessionTitleFeature);
