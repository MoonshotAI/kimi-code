import { ScopeActivation } from '#/_base/di/instantiation';
import { LifecycleScope } from '#/app/scopes';
import { Feature } from '#/features/feature';

import { BuiltinSkillSource, IBuiltinSkillSource } from './catalog/builtinSkillSource';
import { InMemorySkillDiscovery } from './catalog/inMemorySkillDiscovery';
import { ISkillDiscovery } from './catalog/skillDiscovery';
import { IUserFileSkillSource, UserFileSkillSource } from './catalog/userFileSkillSource';
import { ISkillManager, SkillManager } from './manager/skillManager';
import { ISessionSkillCatalog } from './session/skillCatalog';
import { SessionSkillCatalogService } from './session/skillCatalogService';
import { AgentSkillService, IAgentSkillService } from './skillService';
import {
  ISkillsCatalogReminderService,
  SkillsCatalogReminderService,
} from './skillsCatalogReminder';
import { ISkillTool } from './tools/skill';
import { SkillTool } from './tools/skillTool';

export class SkillFeature extends Feature {
  static override readonly name = 'skill';

  constructor() {
    super();
    this.contributeService(LifecycleScope.App, ISkillManager, SkillManager, {
      activation: ScopeActivation.OnDemand,
    });
    this.contributeService(LifecycleScope.App, IBuiltinSkillSource, BuiltinSkillSource, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeService(LifecycleScope.App, IUserFileSkillSource, UserFileSkillSource, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeService(LifecycleScope.App, ISkillDiscovery, InMemorySkillDiscovery, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeService(LifecycleScope.Session, ISessionSkillCatalog, SessionSkillCatalogService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeAgentService(IAgentSkillService, AgentSkillService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeAgentService(ISkillsCatalogReminderService, SkillsCatalogReminderService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeTool(ISkillTool, SkillTool, { name: 'Skill', domain: 'skill' });
  }
}
