import type { LoopToolContext, LoopToolExecutor } from '@moonshot-ai/core/loop/create-loop';
import { textToolContent, ToolExecutor } from '@moonshot-ai/core/tool/tool-executor';
import type {
  ToolExecuteContext,
  ToolExecutorHook,
  ToolReturn,
} from '@moonshot-ai/core/tool/types';

export function executorFrom(
  names: readonly string[],
  execute: (context: ToolExecuteContext<unknown, LoopToolContext>) => Promise<ToolReturn>,
  hook?: ToolExecutorHook<LoopToolContext>,
): LoopToolExecutor {
  return new ToolExecutor<LoopToolContext>(names.map((name) => ({
    name,
    description: name,
    parameters: { type: 'object', additionalProperties: true },
    execute,
  })), { hook });
}

export function successfulExecutor(names: readonly string[], text = 'ok'): LoopToolExecutor {
  return executorFrom(names, async () => ({ content: textToolContent(text) }));
}
