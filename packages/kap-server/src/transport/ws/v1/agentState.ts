import {
  IAgentFullCompactionService,
  IAgentGoalService,
  IAgentHelloWorldService,
  IAgentPermissionModeService,
  IAgentProfileService,
  IAgentStateService,
  IAgentSwarmService,
  IAgentTodoService,
  IAgentToolPolicyService,
  IAgentTowerService,
  MAIN_AGENT_ID,
  planKey,
  specKey,
  type IAgentScopeHandle,
  type ServiceIdentifier,
} from '@moonshot-ai/agent-core-v2';

import { projectGoalStatus } from '../../../protocol/goal';
import type { AgentState, GoalState, TodoItemState, UsageState } from '../../../protocol/ws-agent';
import {
  missingConfiguredModelAlias,
  readLegacyStatus,
} from '../../../services/legacyStatus/legacyStatus';

export function readAgentState(handle: IAgentScopeHandle, running: boolean): AgentState {
  const profile = optionalService(handle, IAgentProfileService);
  let model = profile?.getModel() ?? '';
  const isMain = handle.id === MAIN_AGENT_ID;
  if (isMain && model !== '' && missingConfiguredModelAlias(handle) !== undefined) {
    model = '';
  }
  const toolPolicy = optionalService(handle, IAgentToolPolicyService);
  return {
    status: running ? 'running' : 'idle',
    compacting: Boolean(optionalService(handle, IAgentFullCompactionService)?.compacting),
    model: text(model),
    thinking: model === '' ? undefined : text(profile?.getEffectiveThinkingLevel()),
    permission_mode: optionalService(handle, IAgentPermissionModeService)?.mode,
    plan_mode: planActive(handle),
    spec_mode: specActive(handle),
    swarm_mode: optionalService(handle, IAgentSwarmService)?.isActive === true,
    hello_world_mode: optionalService(handle, IAgentHelloWorldService)?.isActive === true,
    tower_mode: optionalService(handle, IAgentTowerService)?.isActive === true,
    plan_mode_available: isMain && toolPolicy?.isToolActive('ExitPlanMode') === true,
    swarm_mode_available: toolPolicy?.isToolActive('AgentSwarm') === true,
    tower_mode_available: isMain && optionalService(handle, IAgentTowerService)?.toolsAvailable === true,
    goal_mode_available: isMain && toolPolicy?.isToolActive('UpdateGoal') === true,
  };
}

export function readUsageState(handle: IAgentScopeHandle): UsageState | undefined {
  const status = readLegacyStatus(handle);
  if (status === undefined) return undefined;
  return {
    context_tokens: Math.max(0, Math.round(status.contextTokens)),
    max_context_tokens:
      status.maxContextTokens === undefined ? undefined : Math.round(status.maxContextTokens),
  };
}

export function readGoalState(handle: IAgentScopeHandle): GoalState | undefined {
  const goal = optionalService(handle, IAgentGoalService)?.getGoal().goal ?? undefined;
  if (goal === undefined) return undefined;
  return {
    goal_id: goal.goalId,
    objective: goal.objective,
    status: projectGoalStatus(goal.status),
    budget: goal.budget,
    terminal_reason: goal.terminalReason,
    completion_criterion: text(goal.completionCriterion),
    turns_used: goal.turnsUsed,
    tokens_used: goal.tokensUsed,
    wall_clock_ms: Math.max(0, Math.round(goal.wallClockMs)),
  };
}

export function readTodoItems(handle: IAgentScopeHandle): TodoItemState[] {
  const todos = optionalService(handle, IAgentTodoService)?.get() ?? [];
  return todos.map((todo) => ({ title: todo.title, status: todo.status }));
}

function planActive(handle: IAgentScopeHandle): boolean {
  const states = optionalService(handle, IAgentStateService);
  return states?.has(planKey) === true && states.get(planKey).active;
}

function specActive(handle: IAgentScopeHandle): boolean {
  const states = optionalService(handle, IAgentStateService);
  return states?.has(specKey) === true && states.get(specKey).active;
}

export function optionalService<T>(
  handle: IAgentScopeHandle,
  id: ServiceIdentifier<T>,
): T | undefined {
  try {
    return handle.accessor.get(id) as T | undefined;
  } catch {
    return undefined;
  }
}

function text(value: string | undefined): string | undefined {
  return value === undefined || value.length === 0 ? undefined : value;
}
