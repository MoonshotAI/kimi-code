import { createDecorator } from '#/_base/di/instantiation';
import type { AgentToolResultData, ToolDidExecuteContext } from '#/agent/toolExecutor/toolResult';

export interface IAgentExternalHooksService {
  readonly _serviceBrand: undefined;

  rewriteToolOutput(
    context: ToolDidExecuteContext,
    steerSignal?: AbortSignal,
  ): Promise<AgentToolResultData['output'] | undefined>;
}

export const IAgentExternalHooksService =
  createDecorator<IAgentExternalHooksService>('agentExternalHooksService');
