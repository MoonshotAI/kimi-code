import { watch } from 'vue';
import type { AppAgentState, AppAgentUsage, ThinkingLevel } from '../../core/api';
import {
  foldDaemonPlanMode,
  foldDaemonSwarmMode,
  foldDaemonThinkingLevel,
  foldDaemonTowerMode,
} from '../../core/lib';
import { agentStatesStore } from '../stores/agentStates';
import { foldDaemonPluginDevMode, modeStore } from '../stores/mode';
import { permissionsStore } from '../stores/permissions';
import { promptStore } from '../stores/prompt';
import { sessionRuntimeStore } from '../stores/sessionRuntime';
import { sessionsStore } from '../stores/sessions';

const MAIN_AGENT_ID = 'main';
const MAIN_AGENT_STATE_WAIT_MS = 3000;

export function useMainAgentState() {
  function mainCompacting(sessionId: string): boolean {
    return agentStatesStore().stateOf(sessionId, MAIN_AGENT_ID)?.compacting === true;
  }

  function isMainCompactingOrStarting(sessionId: string): boolean {
    return mainCompacting(sessionId) || promptStore().compactRequestFor(sessionId) !== undefined;
  }

  function markSessionStatusSettled(sid: string): void {
    if (sessionRuntimeStore().sessionStatusSettledBySession[sid] === true) return;
    sessionRuntimeStore().sessionStatusSettledBySession = { ...sessionRuntimeStore().sessionStatusSettledBySession, [sid]: true };
  }

  function whenSessionStatusSettled(sessionId: string): Promise<void> {
    if (sessionRuntimeStore().sessionStatusSettledBySession[sessionId] === true) return Promise.resolve();
    return new Promise((resolve) => {
      const finish = (): void => {
        clearTimeout(timer);
        stop();
        resolve();
      };
      const timer = setTimeout(finish, MAIN_AGENT_STATE_WAIT_MS);
      const stop = watch(
        () => sessionRuntimeStore().sessionStatusSettledBySession[sessionId] === true,
        (settled) => {
          if (settled) finish();
        },
      );
    });
  }

  function applyMainAgentState(sessionId: string, state: AppAgentState): void {
    if (state.model !== undefined && state.model !== '' && sessionRuntimeStore().unavailableModelBySession?.[sessionId] !== undefined) {
      const nextUnavailable = { ...sessionRuntimeStore().unavailableModelBySession };
      delete nextUnavailable[sessionId];
      sessionRuntimeStore().unavailableModelBySession = nextUnavailable;
    }
    foldDaemonPlanMode(modeStore(), sessionId, state.planMode);
    foldDaemonSwarmMode(modeStore(), sessionId, state.swarmMode);
    foldDaemonTowerMode(modeStore(), sessionId, state.towerMode);
    modeStore().saveTowerModeToStorage();
    if (state.pluginDevMode !== undefined) {
      foldDaemonPluginDevMode(modeStore(), sessionId, state.pluginDevMode);
      modeStore().savePluginDevModeToStorage();
    }
    if (sessionRuntimeStore().peekRuntime(sessionId)?.pendingModel === undefined) {
      const model = state.model ?? '';
      sessionsStore().updateSession(sessionId, (s) => (s.model === model ? s : { ...s, model }));
    }
    if (state.thinking !== undefined) {
      foldDaemonThinkingLevel(modeStore(), sessionId, state.thinking as ThinkingLevel);
    } else if (modeStore().pendingThinkingBySession[sessionId] === undefined) {
      delete modeStore().thinkingBySession[sessionId];
    }
    if (state.permissionMode !== undefined) {
      permissionsStore().foldDaemonMode(sessionId, state.permissionMode);
    }
    markSessionStatusSettled(sessionId);
  }

  function resyncMainAgentState(sessionId: string): void {
    const state = agentStatesStore().stateOf(sessionId, MAIN_AGENT_ID);
    if (state !== undefined) applyMainAgentState(sessionId, state);
  }

  function applyMainAgentUsage(sessionId: string, usage: AppAgentUsage): void {
    const contextLimit = usage.contextLimit ?? 0;
    sessionsStore().updateSession(sessionId, (s) =>
      s.usage.contextTokens === usage.contextTokens && s.usage.contextLimit === contextLimit
        ? s
        : { ...s, usage: { ...s.usage, contextTokens: usage.contextTokens, contextLimit } },
    );
  }

  function observeNewSessionAgentState(): () => void {
    return watch(
      () => sessionsStore().sessions.map((s) => s.id),
      (ids, previous) => {
        const known = new Set(previous);
        for (const id of ids) {
          if (known.has(id)) continue;
          resyncMainAgentState(id);
          const usage = agentStatesStore().usageOf(id, MAIN_AGENT_ID);
          if (usage !== undefined) applyMainAgentUsage(id, usage);
        }
      },
    );
  }

  return {
    mainCompacting,
    isMainCompactingOrStarting,
    markSessionStatusSettled,
    whenSessionStatusSettled,
    applyMainAgentState,
    resyncMainAgentState,
    applyMainAgentUsage,
    observeNewSessionAgentState,
  };
}
