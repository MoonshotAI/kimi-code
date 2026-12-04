import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { Service } from '#/_base/di/service';
import { LifecycleScope } from '#/app/scopes';
import { IAgentReminderService } from '#/features/reminder/reminderService';

import { isToolSelectAnnouncementDisclosure, LOADABLE_TOOLS_VARIANT, RETRIEVED_TOOLS_VARIANT } from './dynamicTools';
import { IAgentToolSelectService } from './toolSelect';
import { IAgentToolSelectAnnouncementsService } from './toolSelectAnnouncements';

export class AgentToolSelectAnnouncementsService
  extends Service
  implements IAgentToolSelectAnnouncementsService
{
  declare readonly _serviceBrand: undefined;

  constructor(
    @IAgentToolSelectService toolSelect: IAgentToolSelectService,
    @IAgentReminderService reminder: IAgentReminderService,
  ) {
    super();
    this._register(
      reminder.register(LOADABLE_TOOLS_VARIANT, async ({ lastDisclosure, signal }) => {
        await toolSelect.prepareForRequest(signal);
        return toolSelect.loadableToolsAnnouncement(
          isToolSelectAnnouncementDisclosure(lastDisclosure) ? lastDisclosure : undefined,
        );
      }),
    );
    this._register(
      reminder.register(RETRIEVED_TOOLS_VARIANT, async ({ signal }) => {
        await toolSelect.prepareForRequest(signal);
        return toolSelect.retrievedToolsAnnouncement();
      }),
    );
  }
}

registerScopedService(
  LifecycleScope.Agent,
  IAgentToolSelectAnnouncementsService,
  AgentToolSelectAnnouncementsService,
  ScopeActivation.OnScopeCreated,
  'toolSelect',
);
