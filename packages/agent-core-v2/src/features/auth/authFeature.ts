import { LifecycleScope } from '#/app/scopes';
import { Feature } from '#/features/feature';

import { IAuthSummaryService, IOAuthService, IKimiAccount } from './auth';
import { IAuthLegacyService } from './authLegacy';
import { AuthLegacyService } from './authLegacyService';
import { AuthSummaryService, OAuthService, KimiAccountService } from './authService';

export class AuthFeature extends Feature {
  static override readonly name = 'auth';

  constructor() {
    super();
    this.contributeService(LifecycleScope.App, IOAuthService, OAuthService);
    this.contributeService(LifecycleScope.App, IKimiAccount, KimiAccountService);
    this.contributeService(LifecycleScope.App, IAuthSummaryService, AuthSummaryService);
    this.contributeService(LifecycleScope.App, IAuthLegacyService, AuthLegacyService);
  }
}
