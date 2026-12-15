import { createToolExecutorHookRegistry } from '@moonshot-ai/core/hook';
import type { AgentToolContext, AgentToolHook } from '#/agent/toolExecutor/toolExecutor';
import type { AgentToolPreparation } from '#/agent/toolExecutor/toolPrepared';
import type { ToolExecutorHook } from '@moonshot-ai/core/tool/types';

export function toolExecutorHook(
  hooks: readonly AgentToolHook[],
): ToolExecutorHook<AgentToolContext, AgentToolPreparation> {
  const registry = createToolExecutorHookRegistry<AgentToolContext, AgentToolPreparation>();
  for (const hook of hooks) {
    if (hook.validating !== undefined) registry.addToolHook({ point: 'validating', hook: hook.validating.bind(hook) });
    if (hook.starting !== undefined) registry.addToolHook({ point: 'starting', hook: hook.starting.bind(hook) });
    if (hook.beforeExecute !== undefined) {
      registry.addToolHook({ point: 'beforeExecute', hook: hook.beforeExecute.bind(hook) });
    }
    if (hook.observe !== undefined) registry.addToolHook({ point: 'observe', hook: hook.observe.bind(hook) });
  }
  return registry.hook;
}
