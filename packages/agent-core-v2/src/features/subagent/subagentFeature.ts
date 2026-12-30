import { ScopeActivation } from '#/_base/di/instantiation';
import { LifecycleScope } from '#/app/scopes';
import { Feature } from '#/features/feature';

import { IAgentSubagentModelsReminderService } from './agent/subagentModelsReminder';
import { AgentSubagentModelsReminderService } from './agent/subagentModelsReminderService';
import { ISubagentRolesReminder, subagentRolesReminderService } from './agent/subagentRolesReminder';
import {
  CloudSecondaryModelService,
  ICloudSecondaryModelService,
} from './session/cloudSecondaryModel';
import { ISessionSubagentService } from './session/subagent';
import { ISessionSubagentScopeCacheService } from './session/subagentScopeCache';
import { SessionSubagentScopeCacheService } from './session/subagentScopeCacheService';
import { SessionSubagentService } from './session/subagentService';
import { ISubagentTool } from './tools/agent/agent';
import { SubagentTool } from './tools/agent/agentTool';

export class SubagentFeature extends Feature {
  static override readonly name = 'subagent';

  constructor() {
    super();
    this.contributeService(
      LifecycleScope.App,
      ICloudSecondaryModelService,
      CloudSecondaryModelService,
      { activation: ScopeActivation.OnScopeCreated },
    );
    this.contributeService(LifecycleScope.Session, ISessionSubagentService, SessionSubagentService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeService(
      LifecycleScope.Session,
      ISessionSubagentScopeCacheService,
      SessionSubagentScopeCacheService,
      { activation: ScopeActivation.OnScopeCreated },
    );
    this.contributeAgentService(
      IAgentSubagentModelsReminderService,
      AgentSubagentModelsReminderService,
      { activation: ScopeActivation.OnScopeCreated },
    );
    this.contributeAgentService(ISubagentRolesReminder, subagentRolesReminderService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeTool(ISubagentTool, SubagentTool, {
      name: 'Agent',
      domain: 'subagent',
      requiredEnvironmentCapabilities: ['process'],
    });
  }
}
