import { createDecorator } from '#/_base/di/instantiation';
import type { ToolDidExecuteContext } from '#/agent/toolExecutor/toolHooks';
import type { ExecutableToolResult } from '#/tool/toolContract';

export interface IAgentExternalHooksService {
  readonly _serviceBrand: undefined;

  rewriteToolOutput(
    context: ToolDidExecuteContext,
    steerSignal?: AbortSignal,
  ): Promise<ExecutableToolResult['output'] | undefined>;
}

export const IAgentExternalHooksService =
  createDecorator<IAgentExternalHooksService>('agentExternalHooksService');
