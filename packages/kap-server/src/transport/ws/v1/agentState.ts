import {
  IAgentCronService,
  IAgentFullCompactionService,
  IAgentGoalService,
  IAgentPermissionModeService,
  IAgentLoopService,
  IAgentStateService,
  IAgentSwarmService,
  IAgentTodoService,
  IAgentTowerService,
  MAIN_AGENT_ID,
  missingConfiguredModelAlias,
  planKey,
  type IAgentScopeHandle,
  type ServiceIdentifier,
} from '@moonshot-ai/agent-core-v2';

import type {
  AgentState,
  ContextState,
  GoalState,
  TodoItemState,
} from '../../../protocol/ws-agent';
import type { CronJobState } from '../../../protocol/rest-cron';
import { readLegacyStatus } from '../../../services/legacyStatus/legacyStatus';

interface ProfileSnapshot {
  readonly key: string;
  readonly revision: number;
}

const profileSnapshots = new WeakMap<IAgentScopeHandle, ProfileSnapshot>();
let lastProfileRevision = 0;

export function readAgentState(handle: IAgentScopeHandle | undefined, running: boolean): AgentState {
  if (handle === undefined) {
    return {
      status: running ? 'running' : 'idle',
      compacting: false,
      plan_mode: false,
      swarm_mode: false,
      tower_mode: false,
    };
  }
  const profile = optionalService(handle, IAgentLoopService);
  let model = profile?.getModel() ?? '';
  const isMain = handle.id === MAIN_AGENT_ID;
  const missingModel = isMain && model !== '' ? missingConfiguredModelAlias(handle) : undefined;
  if (missingModel !== undefined) model = '';
  const settings = {
    model: text(model),
    missing_model: missingModel,
    thinking: model === '' ? undefined : text(profile?.getEffectiveThinkingLevel()),
    permission_mode: optionalService(handle, IAgentPermissionModeService)?.mode,
    plan_mode: planActive(handle),
    swarm_mode: optionalService(handle, IAgentSwarmService)?.isActive === true,
    tower_mode: optionalService(handle, IAgentTowerService)?.isActive === true,
  };
  return {
    status: running ? 'running' : 'idle',
    compacting: (optionalService(handle, IAgentFullCompactionService)?.compacting ?? null) !== null,
    ...settings,
    profile_revision: profileRevision(handle, JSON.stringify(settings)),
  };
}

export function readContextState(handle: IAgentScopeHandle): ContextState | undefined {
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
    objective: goal.objective,
    status: goal.status,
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

export function readCronJobs(handle: IAgentScopeHandle, now?: number): CronJobState[] {
  const cron = optionalService(handle, IAgentCronService);
  if (cron === undefined) return [];
  const sampledAt = now ?? (typeof cron.now === 'function' ? cron.now() : Date.now());
  return cron.list().map((task) => {
    const lastFiredAt = task.lastFiredAt;
    const nextFireAt = cron.getNextFireForTask(task.id);
    return {
      id: task.id,
      cron: task.cron,
      prompt: task.prompt,
      recurring: task.recurring !== false,
      created_at: new Date(task.createdAt).toISOString(),
      last_fired_at: lastFiredAt === undefined ? null : new Date(lastFiredAt).toISOString(),
      next_fire_at: nextFireAt === null ? null : new Date(nextFireAt).toISOString(),
      stale: cron.isStale(task, sampledAt),
    };
  });
}

function profileRevision(handle: IAgentScopeHandle, key: string): number {
  const previous = profileSnapshots.get(handle);
  if (previous?.key === key) return previous.revision;
  lastProfileRevision = Math.max(lastProfileRevision + 1, Date.now());
  profileSnapshots.set(handle, { key, revision: lastProfileRevision });
  return lastProfileRevision;
}

function planActive(handle: IAgentScopeHandle): boolean {
  const states = optionalService(handle, IAgentStateService);
  return states?.has(planKey) === true && states.get(planKey).active;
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
