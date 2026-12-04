import { Feature } from '#/features/feature';
import { registerFeature } from '#/features/featureRegistry';

import { AgentLlmRequestObserver, IAgentLlmRequestObserver } from './llmRequestObserver';

export class LlmObservationFeature extends Feature {
  static override readonly name = 'llmObservation';

  constructor() {
    super();
    this.contributeLlmObserver(IAgentLlmRequestObserver, AgentLlmRequestObserver);
  }
}

registerFeature(LlmObservationFeature);
