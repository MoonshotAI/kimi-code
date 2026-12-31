import { ackPlanPending, ackSwarmPending, ackThinkingPending, ackTowerPending } from '../../core/lib';
import { isSessionWriteConflictError } from '../../core/api';
import { getClientApi } from '../client/api';
import { markSessionOccupied } from '../client/sessionOccupancy';
import type { PersistSessionProfilePatch } from '../client/useModelProviderState';
import { agentStatesStore } from '../stores/agentStates';
import { authStore } from '../stores/auth';
import { ackPluginDevPending, modeStore } from '../stores/mode';
import { permissionsStore } from '../stores/permissions';
import { sessionAccessStore } from '../stores/sessionAccess';
import { sessionRuntimeStore } from '../stores/sessionRuntime';
import { sessionsStore } from '../stores/sessions';
import { useMainAgentState } from './useMainAgentState';
import { useSessionHost } from './useSessionHost';
import { useWarningActions } from './useWarningActions';

const MAIN_AGENT_ID = 'main';

interface ProfileWriteTokens {
  model: number | undefined;
  thinking: number | undefined;
  swarm: number | undefined;
  tower: number | undefined;
  pluginDev: number | undefined;
  plan: number | undefined;
  permission: number | undefined;
}

export function useSessionProfile() {
  const { pushOperationFailure } = useWarningActions();
  const { resyncMainAgentState } = useMainAgentState();
  const { chatHostId } = useSessionHost();

  function persistSessionProfile(
    patch: PersistSessionProfilePatch,
    sessionId?: string,
    preserveDraftThinking = false,
  ): Promise<boolean> {
    const sid = sessionId ?? sessionsStore().activeSessionId;
    if (!sid || sessionAccessStore().isReadOnly(sid)) return Promise.resolve(false);
    const tokens: ProfileWriteTokens = {
      model: patch.model !== undefined ? sessionRuntimeStore().peekRuntime(sid)?.pendingModel : undefined,
      thinking: patch.thinking !== undefined ? modeStore().pendingThinkingBySession[sid] : undefined,
      swarm: patch.swarmMode !== undefined ? modeStore().pendingSwarmBySession[sid] : undefined,
      tower: patch.towerMode !== undefined ? modeStore().pendingTowerBySession[sid] : undefined,
      pluginDev: patch.pluginDevMode !== undefined ? modeStore().pendingPluginDevBySession[sid] : undefined,
      plan: patch.planMode !== undefined ? modeStore().pendingPlanBySession[sid] : undefined,
      permission:
        patch.permissionMode !== undefined && permissionsStore().explicit[sid] === patch.permissionMode
          ? permissionsStore().explicitSeqFor(sid)
          : undefined,
    };
    const chainMap = sessionRuntimeStore().profileWriteChainBySid;
    const prev = chainMap.get(sid) ?? Promise.resolve(true);
    const teardownGen = permissionsStore().sessionTeardownGenFor(sid);
    permissionsStore().noteSubmitPrepStart(sid);
    const run = prev.then(async (prevOk) => {
      if (permissionsStore().sessionTeardownGenFor(sid) !== teardownGen) return false;
      return (await writeSessionProfile(sid, patch, tokens, preserveDraftThinking)) && prevOk;
    });
    chainMap.set(sid, run);
    return run.then((ok) => {
      if (chainMap.get(sid) === run) chainMap.delete(sid);
      permissionsStore().noteSubmitPrepEnd(sid);
      return ok;
    });
  }

  async function writeSessionProfile(
    sid: string,
    patch: PersistSessionProfilePatch,
    tokens: ProfileWriteTokens,
    preserveDraftThinking: boolean,
  ): Promise<boolean> {
    let ok = true;
    try {
      const updated = await getClientApi().updateSession(sid, patch);
      if (updated.agent !== undefined) agentStatesStore().applySettings(sid, MAIN_AGENT_ID, updated.agent);
    } catch (err) {
      ok = false;
      if (isSessionWriteConflictError(err)) {
        markSessionOccupied(sid, err);
      } else {
        pushOperationFailure('persistSessionProfile', err, { sessionId: sid });
      }
    }
    sessionRuntimeStore().ackModelPending(sid, tokens.model);
    ackThinkingPending(modeStore(), sid, tokens.thinking);
    ackSwarmPending(modeStore(), sid, tokens.swarm);
    ackTowerPending(modeStore(), sid, tokens.tower);
    ackPluginDevPending(modeStore(), sid, tokens.pluginDev);
    ackPlanPending(modeStore(), sid, tokens.plan);
    const reported = agentStatesStore().stateOf(sid, MAIN_AGENT_ID)?.permissionMode;
    if (ok && reported !== undefined) permissionsStore().foldDaemonMode(sid, reported);
    permissionsStore().settleExplicit(sid, tokens.permission, ok);
    if (!ok || !preserveDraftThinking) resyncMainAgentState(sid);
    return ok;
  }

  async function whenSessionProfileSettled(sid: string): Promise<boolean> {
    if (chatHostId(sid) === undefined && authStore().switchingWorkspaceKey !== null) {
      await authStore().waitForWorkspaceSwitch();
      if (authStore().businessMembershipRevokedOpen) return false;
    }
    let ok = true;
    for (;;) {
      const tail = sessionRuntimeStore().profileWriteChainBySid.get(sid);
      if (tail === undefined) return ok;
      ok = (await tail) && ok;
      if (sessionRuntimeStore().profileWriteChainBySid.get(sid) === tail) return ok;
    }
  }

  return { persistSessionProfile, whenSessionProfileSettled };
}
