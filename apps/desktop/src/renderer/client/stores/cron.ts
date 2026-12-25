import { ref } from 'vue';
import { defineStore } from 'pinia';
import type { AppCronJob } from '../../core/api';
import { clientPinia } from './pinia';

const NO_JOBS: readonly AppCronJob[] = [];
const NON_EMPTY_EXPANDED_STORAGE_KEY = 'kimi.sessionCronExpanded';

function readPersistedExpanded(): boolean {
  if (typeof localStorage === 'undefined') return true;
  try {
    const raw = localStorage.getItem(NON_EMPTY_EXPANDED_STORAGE_KEY);
    if (raw === 'false' || raw === '0') return false;
    if (raw === 'true' || raw === '1') return true;
  } catch {}
  return true;
}

function writePersistedExpanded(value: boolean): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(NON_EMPTY_EXPANDED_STORAGE_KEY, value ? 'true' : 'false');
  } catch {}
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export const useCronStore = defineStore('kimi.cron', () => {
  const jobsBySession = ref<Record<string, readonly AppCronJob[]>>({});
  const loadingBySession = ref<Record<string, boolean>>({});
  const errorBySession = ref<Record<string, string | null>>({});
  const busyJobs = ref<Record<string, boolean>>({});
  const nonEmptyExpanded = ref<boolean>(readPersistedExpanded());
  const loadGenerations = new Map<string, number>();
  const deleteRequests = new Map<string, symbol>();

  function setNonEmptyExpanded(value: boolean): void {
    nonEmptyExpanded.value = value;
    writePersistedExpanded(value);
  }

  function jobsOf(sessionId: string | null): readonly AppCronJob[] {
    return sessionId === null ? NO_JOBS : (jobsBySession.value[sessionId] ?? NO_JOBS);
  }

  function isLoading(sessionId: string | null): boolean {
    return sessionId !== null && loadingBySession.value[sessionId] === true;
  }

  function errorOf(sessionId: string | null): string | null {
    return sessionId === null ? null : (errorBySession.value[sessionId] ?? null);
  }

  function isJobBusy(sessionId: string, jobId: string): boolean {
    return busyJobs.value[`${sessionId}:${jobId}`] === true;
  }

  function applyCronFrame(sessionId: string, jobs: readonly AppCronJob[]): void {
    loadGenerations.set(sessionId, (loadGenerations.get(sessionId) ?? 0) + 1);
    jobsBySession.value[sessionId] = [...jobs];
    loadingBySession.value[sessionId] = false;
    errorBySession.value[sessionId] = null;
  }

  function beginLoad(sessionId: string): number {
    const generation = (loadGenerations.get(sessionId) ?? 0) + 1;
    loadGenerations.set(sessionId, generation);
    loadingBySession.value[sessionId] = true;
    errorBySession.value[sessionId] = null;
    return generation;
  }

  function completeLoad(
    sessionId: string,
    generation: number,
    jobs: readonly AppCronJob[],
  ): 'applied' | 'superseded' {
    if (loadGenerations.get(sessionId) !== generation) return 'superseded';
    jobsBySession.value[sessionId] = [...jobs];
    loadingBySession.value[sessionId] = false;
    return 'applied';
  }

  function failLoad(
    sessionId: string,
    generation: number,
    err: unknown,
  ): 'error' | 'superseded' {
    if (loadGenerations.get(sessionId) !== generation) return 'superseded';
    loadingBySession.value[sessionId] = false;
    errorBySession.value[sessionId] = errorText(err);
    return 'error';
  }

  function beginDelete(sessionId: string, jobId: string): symbol {
    const key = `${sessionId}:${jobId}`;
    const request = Symbol('deleteCronJob');
    deleteRequests.set(key, request);
    busyJobs.value[key] = true;
    return request;
  }

  function isCurrentDelete(sessionId: string, jobId: string, request: symbol): boolean {
    return deleteRequests.get(`${sessionId}:${jobId}`) === request;
  }

  function removeLocalJob(sessionId: string, jobId: string): void {
    loadGenerations.set(sessionId, (loadGenerations.get(sessionId) ?? 0) + 1);
    jobsBySession.value[sessionId] = jobsOf(sessionId).filter((item) => item.id !== jobId);
    loadingBySession.value[sessionId] = false;
    errorBySession.value[sessionId] = null;
  }

  function endDelete(sessionId: string, jobId: string, request: symbol): void {
    const key = `${sessionId}:${jobId}`;
    if (deleteRequests.get(key) === request) {
      deleteRequests.delete(key);
      delete busyJobs.value[key];
    }
  }

  function $resetSession(sessionId: string): void {
    loadGenerations.set(sessionId, (loadGenerations.get(sessionId) ?? 0) + 1);
    delete jobsBySession.value[sessionId];
    delete loadingBySession.value[sessionId];
    delete errorBySession.value[sessionId];
    const prefix = `${sessionId}:`;
    for (const key of Object.keys(busyJobs.value)) {
      if (key.startsWith(prefix)) delete busyJobs.value[key];
    }
    for (const key of deleteRequests.keys()) {
      if (key.startsWith(prefix)) deleteRequests.delete(key);
    }
  }

  function resetCron(): void {
    jobsBySession.value = {};
    loadingBySession.value = {};
    errorBySession.value = {};
    busyJobs.value = {};
    nonEmptyExpanded.value = true;
    loadGenerations.clear();
    deleteRequests.clear();
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.removeItem(NON_EMPTY_EXPANDED_STORAGE_KEY);
      } catch {}
    }
  }

  return {
    jobsBySession,
    loadingBySession,
    errorBySession,
    nonEmptyExpanded,
    jobsOf,
    isLoading,
    errorOf,
    isJobBusy,
    setNonEmptyExpanded,
    applyCronFrame,
    beginLoad,
    completeLoad,
    failLoad,
    beginDelete,
    isCurrentDelete,
    removeLocalJob,
    endDelete,
    $resetSession,
    resetCron,
  };
});

export function cronStore() {
  return useCronStore(clientPinia);
}
