import { Feature } from '#/features/feature';
import { registerFeature } from '#/features/featureRegistry';

import { AgentCacheBreakObserver, IAgentCacheBreakObserver } from './cacheBreakObservation';

export class CacheBreakFeature extends Feature {
  static override readonly name = 'cacheBreak';

  constructor() {
    super();
    this.contributeAgentService(IAgentCacheBreakObserver, AgentCacheBreakObserver);
  }
}

registerFeature(CacheBreakFeature);
