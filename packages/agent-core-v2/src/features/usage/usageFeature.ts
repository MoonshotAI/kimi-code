import { LifecycleScope } from '#/app/scopes';
import { Feature } from '#/features/feature';
import { registerFeature } from '#/features/featureRegistry';

import { IAgentCacheProbeService } from './agent/cacheProbe';
import { AgentCacheProbeService } from './agent/cacheProbeService';
import { ISessionUsageService } from './session/sessionUsage';
import { SessionUsageService } from './session/sessionUsageService';
import { UsageAgentModelDefinition } from './session/usageAgentModel';

export class UsageFeature extends Feature {
  static override readonly name = 'usage';

  constructor() {
    super();
    this.contributeAgentModel(UsageAgentModelDefinition);
    this.contributeService(LifecycleScope.Session, ISessionUsageService, SessionUsageService);
    this.contributeAgentService(IAgentCacheProbeService, AgentCacheProbeService);
  }
}

registerFeature(UsageFeature);
