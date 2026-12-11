import { createToolExecutorHookRegistry } from '@moonshot-ai/core/hook';
import type { AgentToolHook } from '#/agent/toolExecutor/toolExecutor';
import type { LegacyToolAgentContext, LegacyToolPreparation, ToolExecutorHook } from '#/tool/executor';

export function toolExecutorHook(
  hooks: readonly AgentToolHook[],
): ToolExecutorHook<LegacyToolAgentContext, LegacyToolPreparation> {
  const registry = createToolExecutorHookRegistry<LegacyToolAgentContext, LegacyToolPreparation>();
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
