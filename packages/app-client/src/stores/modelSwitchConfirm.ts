import { ref } from 'vue';
import { defineStore } from 'pinia';
import {
  MODEL_SWITCH_CONFIRM_CONFIG_NAME,
  parseModelSwitchConfirmConfig,
  type ModelSwitchAction,
  type ModelSwitchConfirmConfig,
} from '@moonshot-ai/app-core/lib';
import type { ReadRequestOptions } from '@moonshot-ai/app-core/api';
import { getKimiWebApi } from '../client/deps';
import { clientPinia } from './pinia';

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
  const config = ref<ModelSwitchConfirmConfig | undefined>(undefined);
  const pending = ref<ModelSwitchConfirmRequest | null>(null);

  const compactionWaits = new Map<
    string,
    {
      promise: Promise<ModelSwitchCompactionOutcome>;
      resolve: (outcome: ModelSwitchCompactionOutcome) => void;
    }
  >();

  async function refresh(options?: ReadRequestOptions): Promise<void> {
    try {
      const raw = await getKimiWebApi().getClientConfig(MODEL_SWITCH_CONFIRM_CONFIG_NAME, options);
      config.value = raw === null ? undefined : parseModelSwitchConfirmConfig(raw);
    } catch {
      config.value = undefined;
    }
  }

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

  function resetForTest(): void {
    config.value = undefined;
    pending.value = null;
    compactionWaits.clear();
  }

  return {
    config,
    pending,
    refresh,
    peek,
    requestConfirm,
    settle,
    waitCompactionSettled,
    noteCompactionSettled,
    hasCompactionWait,
    resetForTest,
  };
});

export function modelSwitchConfirmStore() {
  return useModelSwitchConfirmStore(clientPinia);
}
