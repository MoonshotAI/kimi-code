import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import { Service } from '#/_base/di/service';
import { ILogService } from '#/_base/log/log';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import { SKILLS_SECTION_PROSE } from '#/app/agentProfileCatalog/profile-shared';
import {
  hashReminderText,
  registerHashReminder,
} from '#/features/reminder/hashStateFold';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';

import { ISessionSkillCatalog } from './session/skillCatalog';

export const SKILLS_CATALOG_REMINDER_VARIANT = 'skills_catalog';

export interface ISkillsCatalogReminderService {
  readonly _serviceBrand: undefined;
}

export const ISkillsCatalogReminderService: ServiceIdentifier<ISkillsCatalogReminderService> =
  createDecorator<ISkillsCatalogReminderService>('skillsCatalogReminderService');

export class SkillsCatalogReminderService
  extends Service
  implements ISkillsCatalogReminderService
{
  declare readonly _serviceBrand: undefined;

  constructor(
    @IAgentReminderService reminder: IAgentReminderService,
    @IAgentScopeContext scopeContext: IAgentScopeContext,
    @IAgentLoopService loop: IAgentLoopService,
    @IAgentToolPolicyService private readonly toolPolicy: IAgentToolPolicyService,
    @ISessionSkillCatalog private readonly skillCatalog: ISessionSkillCatalog,
    @ILogService log: ILogService,
  ) {
    super();
    if (scopeContext.agentId !== MAIN_AGENT_ID) return;
    this._register(
      registerHashReminder(
        reminder,
        SKILLS_CATALOG_REMINDER_VARIANT,
        loop,
        log,
        'skills catalog',
        (signal) => this.resolveSnapshot(signal),
      ),
    );
  }

  private async resolveSnapshot(signal?: AbortSignal): Promise<{ content: string; hash: string; empty: boolean } | undefined> {
    signal?.throwIfAborted();
    const skillActive = this.toolPolicy.isToolActive('Skill');
    if (!skillActive) return undefined;
    await this.skillCatalog.ready;
    signal?.throwIfAborted();

    const listing = this.skillCatalog.catalog.getModelSkillListing();
    const hash = hashReminderText(JSON.stringify({ skillActive, listing }));
    if (listing.length === 0) {
      return { content: 'No skills are currently available; disregard any earlier skill listings.', hash, empty: true };
    }
    return {
      content: `# Skills\n\n${SKILLS_SECTION_PROSE}\n\n${listing}\n\nThis skill listing supersedes any earlier skill listing.`,
      hash,
      empty: false,
    };
  }
}
