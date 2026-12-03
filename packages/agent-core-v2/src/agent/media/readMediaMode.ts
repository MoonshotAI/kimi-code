import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import { Service } from '#/_base/di/service';
import { LifecycleScope } from '#/app/scopes';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { IFlagService } from '#/app/flag/flag';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import { READ_TOOL_NAME } from '#/agent/tools/os/read/read';
import { READ_MEDIA_FILE_TOOL_NAME } from '#/agent/tools/read-media-file/read-media-file';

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
  ) {
    super();
  }

  merged(): boolean {
    const settled = this.loop.settledTools();
    if (settled === undefined) {
      return (
        this.flags.enabled(READ_MEDIA_MERGED_FLAG_ID) &&
        this.toolPolicy.isToolActive(READ_TOOL_NAME) &&
        this.toolPolicy.isToolActive(READ_MEDIA_FILE_TOOL_NAME)
      );
    }
    return (
      this.toolPolicy.isToolActive(READ_MEDIA_FILE_TOOL_NAME) &&
      settled.some((tool) => tool.name === READ_TOOL_NAME) &&
      !settled.some((tool) => tool.name === READ_MEDIA_FILE_TOOL_NAME)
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
