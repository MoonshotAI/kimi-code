import { ref } from 'vue';
import { defineStore } from 'pinia';
import { v4 as randomUUID } from 'uuid';
import { isDaemonApiError, isDaemonNetworkError, type AppUiPreferences } from '../../core/api';
import {
  legacyUiPreferenceValues,
  MAX_UI_PREFERENCE_OPS_PER_BATCH,
  UI_PREFERENCES_IMPORT_VERSION,
  uiPreferences,
  V2_UI_PREFERENCE_KEYS,
  type UiPreferencesMode,
} from '../../core/lib';
import { getClientApi } from '../client/api';
import type { OperationFailureReporter } from '../contracts';
import { clientPinia } from './pinia';

export interface UiPreferencesHooks {
  pushOperationFailure: OperationFailureReporter;
}

let uiPreferencesHooks: UiPreferencesHooks | null = null;

export function setUiPreferencesHooks(next: UiPreferencesHooks | null): void {
  uiPreferencesHooks = next;
}

interface BufferedEvent {
  readonly revision: number;
  readonly changed: Record<string, unknown>;
}

function isNotFound(error: unknown): boolean {
  return (isDaemonApiError(error) && error.code === 404) || (isDaemonNetworkError(error) && error.status === 404);
}

function isUnreachable(error: unknown): boolean {
  return isDaemonNetworkError(error) && error.status === undefined;
}

export const useUiPreferencesStore = defineStore('kimi.uiPreferences', () => {
  const mode = ref<UiPreferencesMode>(uiPreferences.mode);
  const synced = ref(!uiPreferences.bound || uiPreferences.mode === 'server');
  const liveSynced = ref(!uiPreferences.bound);
  const clientId = randomUUID();
  let loading: Promise<void> | undefined;
  let buffered: BufferedEvent[] = [];
  let flushScheduled = false;
  let flushing: Promise<void> | undefined;

  uiPreferences.onChange(() => {
    mode.value = uiPreferences.mode;
  });
  uiPreferences.onQueued(() => scheduleFlush());

  async function fetchSnapshot(): Promise<AppUiPreferences> {
    const api = getClientApi();
    const snapshot = await api.getUiPreferences();
    const importedVersion = uiPreferences.importedVersion;
    if (importedVersion >= UI_PREFERENCES_IMPORT_VERSION && snapshot.revision > 0) return snapshot;
    const legacy = legacyUiPreferenceValues(
      importedVersion === 1 && snapshot.revision > 0 ? V2_UI_PREFERENCE_KEYS : undefined,
    );
    if (Object.keys(legacy).length === 0) {
      uiPreferences.markImported();
      return snapshot;
    }
    await api.importUiPreferences(legacy, clientId);
    uiPreferences.markImported();
    return api.getUiPreferences();
  }

  async function load(): Promise<void> {
    try {
      const snapshot = await fetchSnapshot();
      uiPreferences.applySnapshot(snapshot);
      for (const event of buffered) uiPreferences.applyEvent(event.revision, event.changed);
    } catch (error) {
      if (isNotFound(error)) uiPreferences.fallBackToLocal();
      else if (!isUnreachable(error)) uiPreferencesHooks?.pushOperationFailure('loadUiPreferences', error);
    } finally {
      buffered = [];
      synced.value = true;
      liveSynced.value = true;
    }
    if (uiPreferences.hasQueued()) scheduleFlush();
  }

  function refresh(): Promise<void> {
    if (!uiPreferences.bound) return Promise.resolve();
    loading ??= load().finally(() => {
      loading = undefined;
    });
    return loading;
  }

  function applyServerEvent(revision: number, changed: Record<string, unknown>): void {
    if (loading !== undefined) {
      buffered.push({ revision, changed });
      return;
    }
    if (uiPreferences.applyEvent(revision, changed) === 'behind') void refresh();
  }

  function scheduleFlush(): void {
    if (flushScheduled) return;
    flushScheduled = true;
    queueMicrotask(() => {
      flushScheduled = false;
      void flush();
    });
  }

  async function flush(): Promise<void> {
    await flushing;
    await loading;
    if (uiPreferences.mode !== 'server' || !uiPreferences.hasQueued()) return;
    flushing = drain().finally(() => {
      flushing = undefined;
    });
    await flushing;
  }

  async function drain(): Promise<void> {
    let needsRefresh = false;
    while (uiPreferences.mode === 'server' && uiPreferences.hasQueued()) {
      const ops = uiPreferences.takeQueued(MAX_UI_PREFERENCE_OPS_PER_BATCH);
      const outcome = await sendBatch(ops);
      if (outcome === 'refresh') needsRefresh = true;
      if (outcome === 'stop') return;
    }
    if (needsRefresh) void refresh();
  }

  async function sendBatch(ops: ReturnType<typeof uiPreferences.takeQueued>): Promise<'ok' | 'refresh' | 'stop'> {
    try {
      const result = await getClientApi().patchUiPreferences(ops, clientId);
      return uiPreferences.settle(ops, result) ? 'refresh' : 'ok';
    } catch (error) {
      if (isUnreachable(error)) {
        uiPreferences.requeue(ops);
        return 'stop';
      }
      uiPreferences.settle(ops, undefined);
      if (isNotFound(error)) {
        uiPreferences.fallBackToLocal();
        return 'stop';
      }
      uiPreferencesHooks?.pushOperationFailure('saveUiPreferences', error);
      void refresh();
      return 'stop';
    }
  }

  return {
    mode,
    synced,
    liveSynced,
    refresh,
    applyServerEvent,
    flush,
  };
});

export function uiPreferencesStore() {
  return useUiPreferencesStore(clientPinia);
}
