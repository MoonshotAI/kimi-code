import type { ToolDescription } from '@moonshot-ai/core/llm/message';

import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import { Service } from '#/_base/di/service';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentToolPolicyService } from '#/features/permission/agent/toolPolicy/toolPolicy';
import { MERGED_READ_PARAMETERS } from '#/features/files/tools/read/mergedDefinition';
import { READ_TOOL_NAME } from '#/features/files/tools/read/read';
import { READ_MEDIA_FILE_TOOL_NAME } from '#/features/media/tools/read-media-file/read-media-file';

export interface IAgentReadMediaModeService {
  readonly _serviceBrand: undefined;
  merged(): boolean;
  registersMediaTool(): boolean;
}

export const IAgentReadMediaModeService: ServiceIdentifier<IAgentReadMediaModeService> =
  createDecorator<IAgentReadMediaModeService>('agentReadMediaModeService');

const MERGED_READ_PARAMETERS_JSON = JSON.stringify(MERGED_READ_PARAMETERS);

export function isMergedToolSet(settled: readonly ToolDescription[]): boolean {
  if (settled.some((tool) => tool.name === READ_MEDIA_FILE_TOOL_NAME)) return false;
  const read = settled.find((tool) => tool.name === READ_TOOL_NAME);
  return read !== undefined && JSON.stringify(read.parameters) === MERGED_READ_PARAMETERS_JSON;
}

export class AgentReadMediaModeService extends Service implements IAgentReadMediaModeService {
  declare readonly _serviceBrand: undefined;

  constructor(
    @IAgentLoopService private readonly loop: IAgentLoopService,
    @IAgentToolPolicyService private readonly toolPolicy: IAgentToolPolicyService,
  ) {
    super();
  }

  merged(): boolean {
    const settled = this.loop.settledTools();
    if (settled === undefined) {
      return (
        this.toolPolicy.isToolActive(READ_TOOL_NAME) &&
        this.toolPolicy.isToolActive(READ_MEDIA_FILE_TOOL_NAME)
      );
    }
    return this.toolPolicy.isToolActive(READ_MEDIA_FILE_TOOL_NAME) && isMergedToolSet(settled);
  }

  registersMediaTool(): boolean {
    const settled = this.loop.settledTools();
    return settled === undefined ? !this.merged() : !isMergedToolSet(settled);
  }
}
