import { ScopeActivation } from '#/_base/di/instantiation';
import { LifecycleScope } from '#/app/scopes';
import { Feature } from '#/features/feature';

import './app/flag';
import { IAgentPluginService } from './agent/agentPlugin';
import { AgentPluginService } from './agent/agentPluginService';
import {
  IPluginInstructionsReminderService,
  PluginInstructionsReminderService,
} from './agent/pluginInstructionsReminder';
import { AgentPluginDevService, IAgentPluginDevService } from './agent/pluginDevMode';
import {
  AgentPluginModeService,
  IAgentPluginModeService,
  ISessionPluginModeService,
  SessionPluginModeService,
} from './agent/pluginModeService';
import { IAgentPluginCommandService } from './agent/pluginCommand/pluginCommand';
import { AgentPluginCommandService } from './agent/pluginCommand/pluginCommandService';
import { IPluginMarketplaceService, PluginMarketplaceService } from './app/marketplaceService';
import { IPluginService } from './app/plugin';
import { IPluginBackendService, PluginBackendService } from './app/pluginBackendService';
import { PluginService } from './app/pluginService';
import {
  IPluginRuntimeProviderService,
  PluginRuntimeProviderService,
} from './app/runtimeProviders';
import {
  AgentPluginRuntimeToolService,
  IAgentPluginRuntimeToolService,
  IPluginRuntimeToolService,
  PluginRuntimeToolService,
} from './app/runtimeTools';
import { IPluginUiGovernanceService, PluginUiGovernanceService } from './app/uiGovernance';

export class PluginFeature extends Feature {
  static override readonly name = 'plugin';

  constructor() {
    super();
    this.contributeService(
      LifecycleScope.App,
      IPluginUiGovernanceService,
      PluginUiGovernanceService,
      { activation: ScopeActivation.OnScopeCreated },
    );
    this.contributeService(
      LifecycleScope.App,
      IPluginMarketplaceService,
      PluginMarketplaceService,
      { activation: ScopeActivation.OnScopeCreated },
    );
    this.contributeService(LifecycleScope.App, IPluginService, PluginService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeService(LifecycleScope.App, IPluginBackendService, PluginBackendService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeService(
      LifecycleScope.App,
      IPluginRuntimeToolService,
      PluginRuntimeToolService,
      { activation: ScopeActivation.OnScopeCreated },
    );
    this.contributeService(
      LifecycleScope.App,
      IPluginRuntimeProviderService,
      PluginRuntimeProviderService,
      { activation: ScopeActivation.OnScopeCreated },
    );
    this.contributeService(
      LifecycleScope.Session,
      ISessionPluginModeService,
      SessionPluginModeService,
      { activation: ScopeActivation.OnScopeCreated },
    );
    this.contributeAgentService(IAgentPluginService, AgentPluginService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeAgentService(IPluginInstructionsReminderService, PluginInstructionsReminderService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeAgentService(IAgentPluginCommandService, AgentPluginCommandService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeAgentService(IAgentPluginRuntimeToolService, AgentPluginRuntimeToolService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeAgentService(IAgentPluginDevService, AgentPluginDevService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeAgentService(IAgentPluginModeService, AgentPluginModeService, {
      activation: ScopeActivation.OnScopeCreated,
    });
  }
}
