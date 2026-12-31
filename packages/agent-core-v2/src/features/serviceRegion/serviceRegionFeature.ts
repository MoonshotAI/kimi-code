import { ScopeActivation } from '#/_base/di/instantiation';
import { LifecycleScope } from '#/app/scopes';
import { Feature } from '#/features/feature';

import { RegionService } from './service';
import { IRegionService } from './serviceRegion';

export class ServiceRegionFeature extends Feature {
  static override readonly name = 'serviceRegion';

  constructor() {
    super();
    this.contributeService(LifecycleScope.App, IRegionService, RegionService, {
      activation: ScopeActivation.OnScopeCreated,
    });
  }
}
