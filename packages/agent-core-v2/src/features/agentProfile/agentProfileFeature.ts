import { ScopeActivation } from '#/_base/di/instantiation';
import { LifecycleScope } from '#/app/scopes';
import { Feature } from '#/features/feature';

import { IAgentProfileService } from './agent/profile';
import { AgentProfileService } from './agent/profileService';
import { IAgentAgentsMdReminderService } from './agentsMdReminder/agentsMdReminder';
import { AgentAgentsMdReminderService } from './agentsMdReminder/agentsMdReminderService';
import { IAgentProfileRegistry } from './catalog/agentProfileRegistry';
import { AgentProfileRegistryService } from './catalog/agentProfileRegistryService';
import { IBuiltinAgentProfileLoader } from './catalog/builtinAgentProfileLoader';
import { BuiltinAgentProfileLoaderService } from './catalog/builtinAgentProfileLoaderService';
import { IAgentChangeNotifierService } from './changeNotifier/changeNotifier';
import { AgentChangeNotifierService } from './changeNotifier/changeNotifierService';
import { IAgentCommandService } from './command/agentCommand';
import { AgentCommandService } from './command/agentCommandService';
import { IAgentIdentity } from './identity/agentIdentity';
import { AgentIdentityService } from './identity/agentIdentityService';
import { ISessionAgentProfileCatalog } from './session/sessionAgentProfileCatalog';
import { SessionAgentProfileCatalogService } from './session/sessionAgentProfileCatalogService';

export class AgentProfileFeature extends Feature {
  static override readonly name = 'agentProfile';

  constructor() {
    super();
    this.contributeService(LifecycleScope.App, IAgentIdentity, AgentIdentityService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeService(LifecycleScope.App, IAgentProfileRegistry, AgentProfileRegistryService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeService(
      LifecycleScope.App,
      IBuiltinAgentProfileLoader,
      BuiltinAgentProfileLoaderService,
      {
        activation: ScopeActivation.OnScopeCreated,
      },
    );
    this.contributeService(
      LifecycleScope.Session,
      ISessionAgentProfileCatalog,
      SessionAgentProfileCatalogService,
      {
        activation: ScopeActivation.OnScopeCreated,
      },
    );
    this.contributeAgentService(IAgentCommandService, AgentCommandService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeAgentService(IAgentAgentsMdReminderService, AgentAgentsMdReminderService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeAgentService(IAgentChangeNotifierService, AgentChangeNotifierService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeAgentService(IAgentProfileService, AgentProfileService, {
      activation: ScopeActivation.OnScopeCreated,
    });
  }
}
