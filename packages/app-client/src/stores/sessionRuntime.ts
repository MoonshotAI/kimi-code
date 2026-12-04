import { ref, shallowReactive } from 'vue';
import { defineStore } from 'pinia';
import type { ThinkingLevel } from '@moonshot-ai/app-core/api';
import { clientPinia } from './pinia';

export interface ThinkingOverride {
  readonly level: ThinkingLevel;
  readonly token?: number;
}

export interface SessionRuntime {
  pendingModel: number | undefined;
  subagentCardSerials: Map<string, number> | undefined;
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
  const thinkingOverrideBySession = ref<Record<string, ThinkingOverride>>({});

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

  function thinkingOverride(sessionId: string): ThinkingOverride | undefined {
    return thinkingOverrideBySession.value[sessionId];
  }

  function markThinkingPending(sessionId: string, level: ThinkingLevel): void {
    thinkingWriteSeq += 1;
    thinkingOverrideBySession.value = { ...thinkingOverrideBySession.value, [sessionId]: { level, token: thinkingWriteSeq } };
  }

  function ackThinkingPending(sessionId: string, token: number | undefined): void {
    const entry = thinkingOverrideBySession.value[sessionId];
    if (token === undefined || entry?.token !== token) return;
    thinkingOverrideBySession.value = { ...thinkingOverrideBySession.value, [sessionId]: { level: entry.level } };
  }

  function forgetThinkingOverride(sessionId: string): void {
    if (thinkingOverrideBySession.value[sessionId] === undefined) return;
    const { [sessionId]: _forgotten, ...rest } = thinkingOverrideBySession.value;
    thinkingOverrideBySession.value = rest;
  }

  function settleThinkingOverride(sessionId: string): void {
    const entry = thinkingOverrideBySession.value[sessionId];
    if (entry !== undefined && entry.token === undefined) forgetThinkingOverride(sessionId);
  }

  function $resetSession(sessionId: string): void {
    runtimes.delete(sessionId);
    forgetThinkingOverride(sessionId);
    delete lastTurnReasonChangeBySession.value[sessionId];
    delete forkInFlightBySession.value[sessionId];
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
    thinkingOverrideBySession,
    runtimeFor,
    peekRuntime,
    markModelPending,
    ackModelPending,
    thinkingOverride,
    markThinkingPending,
    ackThinkingPending,
    settleThinkingOverride,
    $resetSession,
    noteLastTurnReasonChange,
  };
});

export function sessionRuntimeStore() {
  return useSessionRuntimeStore(clientPinia);
}
