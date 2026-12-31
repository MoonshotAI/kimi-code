import type { ServiceIdentifier } from '#/_base/di/instantiation';
import type { IAgentScopeHandle } from '#/_base/di/scope';
import type { PromptOrigin } from '#/agent/contextMemory/types';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import { missingConfiguredModelAlias } from '#/agent/profile/missingModel';
import { IAgentStateService } from '#/agent/state/agentState';
import { IFlagService } from '#/app/flag/flag';
import { IAgentFullCompactionService } from '#/features/compaction/fullCompaction';
import { IAgentGoalService } from '#/features/goal/goalService';
import { planKey } from '#/features/plan/planOps';
import { IAgentPluginDevService } from '#/features/plugin/agent/pluginDevMode';
import { UI_PLUGINS_FLAG_ID } from '#/features/plugin/app/flag';
import { IAgentSwarmService } from '#/features/swarm/agent/swarm';
import { IAgentTodoService } from '#/features/todo/todoService';
import { IAgentTowerService } from '#/features/tower/tower';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';

import type {
  AgentState,
  ContextState,
  GoalState,
  QueuedInput,
  TodoItemState,
} from '../protocol/ws-agent';
import { readLegacyStatus } from './legacyStatus';
import { projectPromptContentParts } from '../events/messageProjection';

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
  const uiPluginsEnabled = optionalService(handle, IFlagService)?.enabled(UI_PLUGINS_FLAG_ID) === true;
  const pluginDevActive = optionalService(handle, IAgentPluginDevService)?.isActive === true;
  const settings = {
    model: text(model),
    missing_model: missingModel,
    thinking: model === '' ? undefined : text(profile?.getEffectiveThinkingLevel()),
    permission_mode: optionalService(handle, IAgentPermissionModeService)?.mode,
    plan_mode: planActive(handle),
    swarm_mode: optionalService(handle, IAgentSwarmService)?.isActive === true,
    tower_mode: optionalService(handle, IAgentTowerService)?.isActive === true,
    ...(uiPluginsEnabled || pluginDevActive ? { plugin_dev_mode: pluginDevActive } : {}),
  };
  const compaction = optionalService(handle, IAgentFullCompactionService);
  const compacting = compaction?.compacting ?? null;
  const pendingManual = compaction?.pendingManual ?? null;
  return {
    status: running ? 'running' : 'idle',
    compacting: compacting !== null,
    ...(compacting === null ? {} : { compacting_started_at: new Date(compacting.startedAt).toISOString() }),
    ...(pendingManual === null
      ? {}
      : {
          pending_compaction: {
            prompt_id: pendingManual.promptId,
            ...(pendingManual.instruction === undefined ? {} : { instruction: pendingManual.instruction }),
          },
        }),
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

export function readQueueItems(handle: IAgentScopeHandle): QueuedInput[] {
  const service = optionalService(handle, IAgentLoopService);
  const loop = service?.loop;
  if (loop === undefined) return [];
  return loop.state.inbox.normal.flatMap((message): QueuedInput[] => {
    const promptId = text(message.attributes?.promptId);
    if (promptId === undefined) return [];
    const origin = message.attributes?.origin as PromptOrigin | undefined;
    const user = origin?.kind === 'user' ? origin : undefined;
    const skills = user?.skillActivations?.map((activation) => ({
      name: activation.skillName,
      ...(activation.skillPath === undefined ? {} : { path: activation.skillPath }),
      ...(activation.skillArgs === undefined ? {} : { args: activation.skillArgs }),
    }));
    const clientMetadata = user?.clientMetadata?.[0];
    const userMessageId = text(typeof message.attributes?.userMessageId === 'string' ? message.attributes.userMessageId : undefined);
    const createdAt = text(typeof message.attributes?.createdAt === 'string' ? message.attributes.createdAt : undefined);
    const steer = service?.queuedSteerState?.(promptId);
    return [{
      prompt_id: promptId,
      user_message_id: userMessageId ?? promptId,
      content: projectPromptContentParts(message.content),
      ...(skills === undefined || skills.length === 0 ? {} : { skills }),
      ...(clientMetadata === undefined ? {} : { client_metadata: clientMetadata }),
      created_at: createdAt ?? new Date().toISOString(),
      ...(steer === undefined ? {} : { steer }),
    }];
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
