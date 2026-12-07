import { LifecycleScope } from '#/app/scopes';
import { Feature } from '#/features/feature';
import { registerFeature } from '#/features/featureRegistry';
import { ISessionTokenCountingService } from './session/sessionTokenCounting';
import { SessionTokenCountingService } from './session/sessionTokenCountingService';
import { TokenCountingAgentModelDefinition } from './session/tokenCountingAgentModel';

export class TokenCountingFeature extends Feature {
  static override readonly name = 'tokenCounting';

  constructor() {
    super();
    this.contributeAgentModel(TokenCountingAgentModelDefinition);
    this.contributeService(
      LifecycleScope.Session,
      ISessionTokenCountingService,
      SessionTokenCountingService,
    );
  }
}

registerFeature(TokenCountingFeature);
