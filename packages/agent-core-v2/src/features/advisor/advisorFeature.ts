import { ScopeActivation } from '#/_base/di/scope';
import { LifecycleScope } from '#/app/scopes';
import { Feature } from '#/features/feature';
import { registerFeature } from '#/features/featureRegistry';

import './configSection';
import { IAdvisorInjection, IAdvisorService, IAdvisorTool } from './advisor';
import { AdvisorInjection } from './advisorInjection';
import { AgentAdvisorService } from './advisorService';
import { AdvisorTool } from './advisorTool';

export class AdvisorFeature extends Feature {
  static override readonly name = 'advisor';

  constructor() {
    super();
    this.contributeAgentService(IAdvisorService, AgentAdvisorService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeAgentService(IAdvisorInjection, AdvisorInjection, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeService(LifecycleScope.Agent, IAdvisorTool, AdvisorTool, {
      activation: ScopeActivation.OnDemand,
    });
  }
}

registerFeature(AdvisorFeature);
