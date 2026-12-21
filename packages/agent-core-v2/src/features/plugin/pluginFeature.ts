import { ScopeActivation } from '#/_base/di/instantiation';
import { LifecycleScope } from '#/app/scopes';
import { Feature } from '#/features/feature';

import { IAgentPluginService } from './agent/agentPlugin';
import { AgentPluginService } from './agent/agentPluginService';
import { IAgentPluginCommandService } from './agent/pluginCommand/pluginCommand';
import { AgentPluginCommandService } from './agent/pluginCommand/pluginCommandService';
import { IPluginMarketplaceService, PluginMarketplaceService } from './app/marketplaceService';
import { IPluginService } from './app/plugin';
import { PluginService } from './app/pluginService';

export class PluginFeature extends Feature {
  static override readonly name = 'plugin';

  constructor() {
    super();
    this.contributeService(
      LifecycleScope.App,
      IPluginMarketplaceService,
      PluginMarketplaceService,
      { activation: ScopeActivation.OnScopeCreated },
    );
    this.contributeService(LifecycleScope.App, IPluginService, PluginService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeAgentService(IAgentPluginService, AgentPluginService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeAgentService(IAgentPluginCommandService, AgentPluginCommandService, {
      activation: ScopeActivation.OnScopeCreated,
    });
  }
}
