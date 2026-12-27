import { ScopeActivation } from '#/_base/di/instantiation';
import { Feature } from '#/features/feature';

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
    this.contributeAgentService(IAgentSkillService, AgentSkillService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeAgentService(ISkillsCatalogReminderService, SkillsCatalogReminderService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeTool(ISkillTool, SkillTool, { name: 'Skill', domain: 'skill' });
  }
}
