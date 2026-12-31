import { ScopeActivation } from '#/_base/di/instantiation';
import { LifecycleScope } from '#/app/scopes';
import { Feature } from '#/features/feature';

import { ISessionTakeoverService } from './sessionTakeover';
import { sessionTakeoverService } from './sessionTakeoverService';

export class SessionTakeoverFeature extends Feature {
  static override readonly name = 'sessionTakeover';

  constructor() {
    super();
    this.contributeService(LifecycleScope.App, ISessionTakeoverService, sessionTakeoverService, {
      activation: ScopeActivation.OnScopeCreated,
    });
  }
}
