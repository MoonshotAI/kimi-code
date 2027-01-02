import { ScopeActivation } from '#/_base/di/instantiation';
import { LifecycleScope } from '#/app/scopes';
import { Feature } from '#/features/feature';

import { IBusinessSystemPromptService } from './business/businessSystemPrompt';
import { BusinessSystemPromptService } from './business/businessSystemPromptService';
import { IKimiCodeClientConfigService } from './clientConfig/kimiCodeClientConfig';
import { KimiCodeClientConfigService } from './clientConfig/kimiCodeClientConfigService';
import { IModelSystemPromptService } from './model/modelSystemPrompt';
import { ModelSystemPromptService } from './model/modelSystemPromptService';

export class SystemPromptFeature extends Feature {
  static override readonly name = 'systemPrompt';

  constructor() {
    super();
    this.contributeService(
      LifecycleScope.App,
      IKimiCodeClientConfigService,
      KimiCodeClientConfigService,
      { activation: ScopeActivation.OnScopeCreated },
    );
    this.contributeService(
      LifecycleScope.App,
      IBusinessSystemPromptService,
      BusinessSystemPromptService,
      { activation: ScopeActivation.OnScopeCreated },
    );
    this.contributeService(
      LifecycleScope.App,
      IModelSystemPromptService,
      ModelSystemPromptService,
      { activation: ScopeActivation.OnScopeCreated },
    );
  }
}
