import type { ToolPreparation, ToolReturn } from '@moonshot-ai/core/tool/types';
import {
  GitError,
  TowerProtocolError,
  TowerStore,
  resolveTowerRepoRoot,
  type TowerState,
} from '#/features/tower/protocol/index';
import { agentTaskInfo } from '#/features/task/agent/handler';
import type { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { failedToolReturn, type AgentToolPrepared } from '#/agent/toolExecutor/toolPrepared';
import type { ISessionManager } from '#/app/sessionManager/sessionManager';
import type { ISessionContext } from '#/session/sessionContext/sessionContext';

export function newTowerStore(sessionContext: ISessionContext): TowerStore {
  return new TowerStore(resolveTowerRepoRoot(sessionContext.cwd));
}

export const TOWER_MAIN_AGENT_ONLY =
  'Tower orchestration tools are only supported by the main agent.';

export const TOWER_MODE_USER_ENABLED_ONLY =
  'tower mode is not active — only the user can enable it (with /tower on), never the agent. ' +
  'Ask the user to turn tower mode on, then drive the tower protocol.';

export async function assertNoConflictingLiveTowerOwner(
  store: TowerStore,
  sessionContext: Pick<ISessionContext, 'sessionId'>,
  sessions: Pick<ISessionManager, 'get'>,
  message: (owner: string) => string,
): Promise<void> {
  const priorOwner = await store.load().then(
    (state) => state.sessionId,
    () => undefined,
  );
  if (
    priorOwner !== undefined &&
    priorOwner !== sessionContext.sessionId &&
    sessions.get(priorOwner) !== undefined
  ) {
    throw new TowerProtocolError(message(priorOwner));
  }
}

export function callerName(agentId: string, store: TowerStore, state: TowerState): string {
  return store.resolveCallerName(state, agentId);
}

export function runningTowerAgentIds(taskExecutor: IAgentToolExecutorService): ReadonlySet<string> {
  return new Set(
    taskExecutor.handlers().flatMap((handler) => {
      const snapshot = handler.snapshot();
      if (snapshot.status !== 'running' && snapshot.status !== 'stopping') return [];
      if (snapshot.fields.task === undefined) return [];
      const info = agentTaskInfo(handler);
      return info.kind === 'agent' && info.agentId !== undefined ? [info.agentId] : [];
    }),
  );
}

const WAVE_TEARDOWN_DETAIL_LIMIT = 10;

export async function closedWaveTeardownLines(
  store: TowerStore,
  tasks: IAgentToolExecutorService,
): Promise<readonly string[]> {
  try {
    const state = await store.load();
    const openMissions = state.missions.filter(
      (m) => m.status !== 'merged' && m.status !== 'abandoned',
    );
    const allClosed = state.missions.length > 0 && openMissions.length === 0;
    const liveAgentIds = runningTowerAgentIds(tasks);
    const hasUnattendedOpenMission = openMissions.some(
      (mission) =>
        mission.status === 'blocked' ||
        state.roster.agents.some(
          (agent) =>
            agent.kind === 'worker' &&
            (agent.missionId === mission.id || agent.worktree === mission.worktree) &&
            agent.diedAt !== undefined,
        ),
    );
    const unattendedOpen = openMissions.length > 0 && liveAgentIds.size === 0 && hasUnattendedOpenMission;
    if (!allClosed && !unattendedOpen) return [];

    const summary = await store.teardownClosedWave({ liveAgentIds });
    const counts: string[] = [];
    if (summary.removed.length > 0) counts.push(`removed ${String(summary.removed.length)} worktree(s)`);
    if (summary.kept.length > 0) counts.push(`kept ${String(summary.kept.length)}`);
    if (summary.failed.length > 0) counts.push(`failed to remove ${String(summary.failed.length)}`);
    const scope = allClosed
      ? 'Wave complete'
      : 'Closed worktrees only (remaining missions open without running agents)';
    const keepNote = allClosed
      ? 'branches and .tower/comms/ kept'
      : 'open mission worktrees, branches and .tower/comms/ kept';
    const header =
      counts.length === 0
        ? `${scope} — closed worktrees already cleaned up (${keepNote}).`
        : `${scope} — auto worktree cleanup: ${counts.join(', ')} (${keepNote}).`;
    const details = [
      ...summary.kept.map((item) => `kept ${item.worktree}: ${item.reason}`),
      ...summary.failed.map((item) => `failed ${item.worktree}: ${item.reason}`),
    ];
    const shown = details.slice(0, WAVE_TEARDOWN_DETAIL_LIMIT).map((line) => `- ${line}`);
    if (details.length > WAVE_TEARDOWN_DETAIL_LIMIT) {
      shown.push(
        `- …and ${String(details.length - WAVE_TEARDOWN_DETAIL_LIMIT)} more (all reasons in .tower/comms/log/activity.log; tower.teardown({ dry_run: true }) lists mission worktrees only)`,
      );
    }
    return [header, ...shown];
  } catch (error) {
    return [
      `Auto worktree cleanup warning (merge/mission status already saved): ${
        error instanceof Error ? error.message : String(error)
      }. Run tower.teardown() manually to finish cleanup.`,
    ];
  }
}

export function towerOpPreparation(
  toolName: string,
  description: string,
): ToolPreparation<AgentToolPrepared> {
  return {
    type: 'execute',
    prepared: { description, approvalRule: toolName },
  };
}

export async function runTowerTool(
  execute: () => Promise<ToolReturn>,
): Promise<ToolReturn> {
  try {
    return await execute();
  } catch (error) {
    if (error instanceof TowerProtocolError || error instanceof GitError) {
      return failedToolReturn(error.message);
    }
    throw error;
  }
}

export interface TowerCallerToolContext {
  readonly store: TowerStore;
  readonly state: TowerState;
  readonly caller: string;
}

export interface TowerMessagingToolContext {
  readonly store: TowerStore;
  readonly resolved: Awaited<ReturnType<TowerStore['resolveMessagingCaller']>>;
}

export function runTowerCallerTool(
  sessionContext: ISessionContext,
  agentId: string,
  run: (context: TowerCallerToolContext) => Promise<ToolReturn>,
): Promise<ToolReturn> {
  return runTowerTool(async () => {
    const store = newTowerStore(sessionContext);
    const state = await store.load();
    const caller = callerName(agentId, store, state);
    return run({ store, state, caller });
  });
}

export function runTowerMessagingTool(
  sessionContext: ISessionContext,
  agentId: string,
  run: (context: TowerMessagingToolContext) => Promise<ToolReturn>,
): Promise<ToolReturn> {
  return runTowerTool(async () => {
    const store = newTowerStore(sessionContext);
    const resolved = await store.resolveMessagingCaller(
      await store.loadOrRecover(),
      agentId,
    );
    return run({ store, resolved });
  });
}
