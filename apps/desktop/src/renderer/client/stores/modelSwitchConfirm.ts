import { ref } from 'vue';
import { defineStore } from 'pinia';
import {
  MODEL_SWITCH_CONFIRM_CONFIG_NAME,
  parseModelSwitchConfirmConfig,
  type ModelSwitchAction,
  type ModelSwitchConfirmConfig,
} from '../../core/lib';
import { clientPinia } from './pinia';
import { CLIENT_CONFIG_LOADER, createClientConfigLoader } from './clientConfigLoader';

export interface ModelSwitchConfirmRequest {
  fromModel: string;
  toModel: string;
  sessionType: 'old' | 'new';
  hint?: string;
  warning?: string;
  resolve: (action: ModelSwitchAction) => void;
}

export type ModelSwitchCompactionOutcome = 'completed' | 'cancelled' | 'timeout' | 'request-failed';

export const useModelSwitchConfirmStore = defineStore('kimi.modelSwitchConfirm', () => {
  const loader = createClientConfigLoader<ModelSwitchConfirmConfig>(
    MODEL_SWITCH_CONFIRM_CONFIG_NAME,
    parseModelSwitchConfirmConfig,
  );
  const { value: config, refresh, needsLoad, reset: resetConfig } = loader;
  const pending = ref<ModelSwitchConfirmRequest | null>(null);

  const compactionWaits = new Map<
    string,
    {
      promise: Promise<ModelSwitchCompactionOutcome>;
      resolve: (outcome: ModelSwitchCompactionOutcome) => void;
    }
  >();
  const promptQueueHolds = new Map<string, number>();

  function peek(): ModelSwitchConfirmConfig | undefined {
    return config.value;
  }

  function requestConfirm(request: Omit<ModelSwitchConfirmRequest, 'resolve'>): Promise<ModelSwitchAction> {
    return new Promise((resolve) => {
      pending.value?.resolve('cancel');
      pending.value = { ...request, resolve };
    });
  }

  function settle(action: ModelSwitchAction): void {
    const current = pending.value;
    if (current === null) return;
    pending.value = null;
    current.resolve(action);
  }

  function waitCompactionSettled(sessionId: string, timeoutMs: number): Promise<ModelSwitchCompactionOutcome> {
    const existing = compactionWaits.get(sessionId);
    if (existing !== undefined) return existing.promise;
    let resolveWait!: (outcome: ModelSwitchCompactionOutcome) => void;
    const promise = new Promise<ModelSwitchCompactionOutcome>((resolve) => {
      resolveWait = resolve;
    });
    const timer = setTimeout(() => {
      if (compactionWaits.get(sessionId)?.promise === promise) compactionWaits.delete(sessionId);
      resolveWait('timeout');
    }, timeoutMs);
    compactionWaits.set(sessionId, {
      promise,
      resolve: (outcome) => {
        clearTimeout(timer);
        if (compactionWaits.get(sessionId)?.promise === promise) compactionWaits.delete(sessionId);
        resolveWait(outcome);
      },
    });
    return promise;
  }

  function noteCompactionSettled(
    sessionId: string,
    outcome: 'completed' | 'cancelled' | 'request-failed',
  ): void {
    compactionWaits.get(sessionId)?.resolve(outcome);
  }

  function hasCompactionWait(sessionId: string): boolean {
    return compactionWaits.has(sessionId);
  }

  function holdPromptQueue(sessionId: string): () => void {
    promptQueueHolds.set(sessionId, (promptQueueHolds.get(sessionId) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const remaining = (promptQueueHolds.get(sessionId) ?? 1) - 1;
      if (remaining <= 0) promptQueueHolds.delete(sessionId);
      else promptQueueHolds.set(sessionId, remaining);
    };
  }

  function holdsPromptQueue(sessionId: string): boolean {
    return (promptQueueHolds.get(sessionId) ?? 0) > 0;
  }

  function resetForTest(): void {
    resetConfig();
    pending.value = null;
    compactionWaits.clear();
    promptQueueHolds.clear();
  }

  return {
    [CLIENT_CONFIG_LOADER]: loader[CLIENT_CONFIG_LOADER],
    config,
    pending,
    refresh,
    needsLoad,
    peek,
    requestConfirm,
    settle,
    waitCompactionSettled,
    noteCompactionSettled,
    hasCompactionWait,
    holdPromptQueue,
    holdsPromptQueue,
    resetForTest,
  };
});

export function modelSwitchConfirmStore() {
  return useModelSwitchConfirmStore(clientPinia);
}
