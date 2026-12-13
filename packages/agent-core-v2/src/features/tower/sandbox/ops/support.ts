import {
  GitError,
  TowerProtocolError,
  TowerStore,
  resolveTowerRepoRoot,
  type TowerState,
} from '#/features/tower/protocol/index';
import { agentTaskInfo } from '#/agent/task/handler';
import type { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import type { ISessionManager } from '#/app/sessionManager/sessionManager';
import type { ISessionContext } from '#/session/sessionContext/sessionContext';
import type { ExecutableToolResult } from '#/tool/toolContract';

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

export async function runTowerTool(
  execute: () => Promise<ExecutableToolResult>,
): Promise<ExecutableToolResult> {
  try {
    return await execute();
  } catch (error) {
    if (error instanceof TowerProtocolError || error instanceof GitError) {
      return { output: error.message, isError: true };
    }
    throw error;
  }
}
