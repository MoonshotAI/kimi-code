import { LifecycleScope } from '#/app/scopes';
import { Feature } from '#/features/feature';
import { ISessionTokenCountingService } from './session/sessionTokenCounting';
import { SessionTokenCountingService } from './session/sessionTokenCountingService';

export class TokenCountingFeature extends Feature {
  static override readonly name = 'tokenCounting';

  constructor() {
    super();
    this.contributeService(
      LifecycleScope.Session,
      ISessionTokenCountingService,
      SessionTokenCountingService,
    );
  }
}
