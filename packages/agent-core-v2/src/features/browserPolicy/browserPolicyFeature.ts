import { LifecycleScope } from '#/app/scopes';
import { Feature } from '#/features/feature';

import './configSection';
import { ICloudBrowserPolicyService } from './cloudBrowserPolicy';
import { cloudBrowserPolicyService } from './cloudBrowserPolicyService';

export class BrowserPolicyFeature extends Feature {
  static override readonly name = 'browserPolicy';

  constructor() {
    super();
    this.contributeService(
      LifecycleScope.App,
      ICloudBrowserPolicyService,
      cloudBrowserPolicyService,
    );
  }
}
