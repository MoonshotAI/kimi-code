import type { ToolPreparation } from '@moonshot-ai/core/tool/types';
import type { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { syntheticToolFailure } from '#/agent/toolExecutor/toolPrepared';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';

export const CRON_MAIN_AGENT_ONLY = 'Cron tools are only supported by the main agent.';

export const GOAL_MAIN_AGENT_ONLY = 'Goal tools are only supported by the main agent.';

export function mainAgentOnlyPreparation<TPrepared>(
  scopeContext: IAgentScopeContext,
  output: string,
  prepared: TPrepared,
): ToolPreparation<TPrepared> | undefined {
  if (scopeContext.agentId === MAIN_AGENT_ID) return undefined;
  return syntheticToolFailure(output, prepared);
}
