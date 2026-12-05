import { ref, shallowReactive, shallowRef, toRaw } from 'vue';
import { defineStore } from 'pinia';
import type { AppAgentState, ThinkingLevel } from '@moonshot-ai/app-core/api';
import { clientPinia } from './pinia';

export interface SessionRuntime {
  pendingModel: number | undefined;
  subagentCardSerials: Map<string, number> | undefined;
}

interface PendingThinking {
  readonly level: ThinkingLevel;
  readonly token: number;
  readonly settled: boolean;
  readonly base: AppAgentState | undefined;
}

function createSessionRuntime(): SessionRuntime {
  return {
    pendingModel: undefined,
    subagentCardSerials: undefined,
  };
}

export const useSessionRuntimeStore = defineStore('kimi.sessionRuntime', () => {
  const runtimes = shallowReactive(new Map<string, SessionRuntime>());

  const profileWriteChainBySid = new Map<string, Promise<boolean>>();

  const lastTurnReasonChangeBySession = ref<Record<string, number>>({});
  const forkInFlightBySession = ref<Record<string, boolean>>({});
  const pendingThinkingBySession = shallowRef<Record<string, PendingThinking>>({});
  const unavailableModelBySession = ref<Record<string, string>>({});

  function runtimeFor(sessionId: string): SessionRuntime {
    let entry = runtimes.get(sessionId);
    if (entry === undefined) {
      entry = createSessionRuntime();
      runtimes.set(sessionId, entry);
    }
    return entry;
  }

  function peekRuntime(sessionId: string): SessionRuntime | undefined {
    return runtimes.get(sessionId);
  }

  let modelWriteSeq = 0;

  function markModelPending(sessionId: string): number {
    const token = ++modelWriteSeq;
    runtimeFor(sessionId).pendingModel = token;
    return token;
  }

  function ackModelPending(sessionId: string, token: number | undefined): void {
    const entry = runtimes.get(sessionId);
    if (token !== undefined && entry?.pendingModel === token) entry.pendingModel = undefined;
  }

  let thinkingWriteSeq = 0;

  function withoutPendingThinking(sessionId: string): Record<string, PendingThinking> {
    const { [sessionId]: _removed, ...rest } = pendingThinkingBySession.value;
    return rest;
  }

  function markThinkingPending(sessionId: string, level: ThinkingLevel, base: AppAgentState | undefined): number {
    const token = ++thinkingWriteSeq;
    pendingThinkingBySession.value = {
      ...pendingThinkingBySession.value,
      [sessionId]: { level, token, settled: false, base: base === undefined ? undefined : toRaw(base) },
    };
    return token;
  }

  function settleThinkingPending(
    sessionId: string,
    token: number,
    ok: boolean,
    current: AppAgentState | undefined,
  ): void {
    const pending = pendingThinkingBySession.value[sessionId];
    if (pending?.token !== token) return;
    const currentRevision = current?.profileRevision;
    const serverCaughtUp =
      currentRevision !== undefined && currentRevision > (pending.base?.profileRevision ?? -1);
    pendingThinkingBySession.value = ok && !serverCaughtUp
      ? {
          ...pendingThinkingBySession.value,
          [sessionId]: { ...pending, settled: true, base: current === undefined ? undefined : toRaw(current) },
        }
      : withoutPendingThinking(sessionId);
  }

  function pendingThinkingFor(sessionId: string, current: AppAgentState | undefined): ThinkingLevel | undefined {
    const pending = pendingThinkingBySession.value[sessionId];
    if (pending === undefined) return undefined;
    if (!pending.settled) return pending.level;
    return pending.base === (current === undefined ? undefined : toRaw(current)) ? pending.level : undefined;
  }

  function setUnavailableModel(sessionId: string, model: string): void {
    unavailableModelBySession.value = { ...unavailableModelBySession.value, [sessionId]: model };
  }

  function clearUnavailableModel(sessionId: string): void {
    if (unavailableModelBySession.value[sessionId] === undefined) return;
    const { [sessionId]: _removed, ...rest } = unavailableModelBySession.value;
    unavailableModelBySession.value = rest;
  }

  function $resetSession(sessionId: string): void {
    runtimes.delete(sessionId);
    delete lastTurnReasonChangeBySession.value[sessionId];
    delete forkInFlightBySession.value[sessionId];
    if (pendingThinkingBySession.value[sessionId] !== undefined) {
      pendingThinkingBySession.value = withoutPendingThinking(sessionId);
    }
  }

  function noteLastTurnReasonChange(sessionId: string): void {
    lastTurnReasonChangeBySession.value[sessionId] =
      (lastTurnReasonChangeBySession.value[sessionId] ?? 0) + 1;
  }

  return {
    runtimes,
    profileWriteChainBySid,
    lastTurnReasonChangeBySession,
    forkInFlightBySession,
    pendingThinkingBySession,
    unavailableModelBySession,
    runtimeFor,
    peekRuntime,
    markModelPending,
    ackModelPending,
    markThinkingPending,
    settleThinkingPending,
    pendingThinkingFor,
    setUnavailableModel,
    clearUnavailableModel,
    $resetSession,
    noteLastTurnReasonChange,
  };
});

export function sessionRuntimeStore() {
  return useSessionRuntimeStore(clientPinia);
}
