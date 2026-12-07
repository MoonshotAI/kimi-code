import { LifecycleScope } from '#/app/scopes';
import { Feature } from '#/features/feature';
import { registerFeature } from '#/features/featureRegistry';

import { IAuthSummaryService, IOAuthService, IOAuthToolkit } from './auth';
import { IAuthLegacyService } from './authLegacy';
import { AuthLegacyService } from './authLegacyService';
import { AuthSummaryService, OAuthService, OAuthToolkitService } from './authService';

export class AuthFeature extends Feature {
  static override readonly name = 'auth';

  constructor() {
    super();
    this.contributeService(LifecycleScope.App, IOAuthService, OAuthService);
    this.contributeService(LifecycleScope.App, IOAuthToolkit, OAuthToolkitService);
    this.contributeService(LifecycleScope.App, IAuthSummaryService, AuthSummaryService);
    this.contributeService(LifecycleScope.App, IAuthLegacyService, AuthLegacyService);
  }
}

registerFeature(AuthFeature);
