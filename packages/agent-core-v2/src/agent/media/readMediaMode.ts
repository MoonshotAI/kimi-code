import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import { Service } from '#/_base/di/service';
import { LifecycleScope } from '#/app/scopes';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { IFlagService } from '#/app/flag/flag';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import { READ_TOOL_NAME } from '#/agent/tools/os/read/read';
import { READ_MEDIA_FILE_TOOL_NAME } from '#/agent/tools/read-media-file/read-media-file';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import { systemReminderContent } from '#/features/reminder/systemReminder';

import { READ_MEDIA_MERGED_FLAG_ID } from './flag';

export interface IAgentReadMediaModeService {
  readonly _serviceBrand: undefined;
  merged(): boolean;
}

export const IAgentReadMediaModeService: ServiceIdentifier<IAgentReadMediaModeService> =
  createDecorator<IAgentReadMediaModeService>('agentReadMediaModeService');

export class AgentReadMediaModeService extends Service implements IAgentReadMediaModeService {
  declare readonly _serviceBrand: undefined;

  constructor(
    @IFlagService private readonly flags: IFlagService,
    @IAgentLoopService private readonly loop: IAgentLoopService,
    @IAgentToolPolicyService private readonly toolPolicy: IAgentToolPolicyService,
    @IAgentReminderService reminder: IAgentReminderService,
  ) {
    super();
    this._register(
      reminder.register('read_media_merged_change', ({ lastInjection }) => {
        const settled = this.loop.settledTools();
        if (settled === undefined || !settled.some((tool) => tool.name === READ_TOOL_NAME)) return undefined;
        const wanted = this.wanted();
        if (wanted === this.merged()) return undefined;
        const content =
          `Experimental feature "read_media_merged" is now ${wanted ? 'enabled' : 'disabled'}. ` +
          'This session keeps the tools it started with; start a new session (/new) to apply the change, ' +
          'and tell the user if they expect it now.';
        return lastInjection !== undefined && systemReminderContent(lastInjection) === content
          ? undefined
          : content;
      }),
    );
  }

  merged(): boolean {
    const settled = this.loop.settledTools();
    if (settled === undefined) return this.wanted();
    return (
      this.toolPolicy.isToolActive(READ_MEDIA_FILE_TOOL_NAME) &&
      settled.some((tool) => tool.name === READ_TOOL_NAME) &&
      !settled.some((tool) => tool.name === READ_MEDIA_FILE_TOOL_NAME)
    );
  }

  private wanted(): boolean {
    return (
      this.flags.enabled(READ_MEDIA_MERGED_FLAG_ID) &&
      this.toolPolicy.isToolActive(READ_TOOL_NAME) &&
      this.toolPolicy.isToolActive(READ_MEDIA_FILE_TOOL_NAME)
    );
  }
}

registerScopedService(
  LifecycleScope.Agent,
  IAgentReadMediaModeService,
  AgentReadMediaModeService,
  ScopeActivation.OnScopeCreated,
  'media',
);
