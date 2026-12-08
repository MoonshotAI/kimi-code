import { ref } from 'vue';
import { defineStore } from 'pinia';
import { CRON_JOB_NOT_FOUND_CODE, isDaemonApiError, type AppCronJob } from '@moonshot-ai/app-core/api';
import { getClientApi } from '../client/api';
import { clientPinia } from './pinia';

const NO_JOBS: readonly AppCronJob[] = [];

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export const useCronStore = defineStore('kimi.cron', () => {
  const jobsBySession = ref<Record<string, readonly AppCronJob[]>>({});
  const loadingBySession = ref<Record<string, boolean>>({});
  const errorBySession = ref<Record<string, string | null>>({});
  const busyJobs = ref<Record<string, boolean>>({});
  const loadGenerations = new Map<string, number>();
  const deleteRequests = new Map<string, symbol>();
  const wsSyncedSessions = new Set<string>();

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

  function isWsSynced(sessionId: string): boolean {
    return wsSyncedSessions.has(sessionId);
  }

  function applyCronFrame(sessionId: string, jobs: readonly AppCronJob[]): void {
    loadGenerations.set(sessionId, (loadGenerations.get(sessionId) ?? 0) + 1);
    wsSyncedSessions.add(sessionId);
    jobsBySession.value[sessionId] = [...jobs];
    loadingBySession.value[sessionId] = false;
    errorBySession.value[sessionId] = null;
  }

  async function loadCronJobs(sessionId: string): Promise<'applied' | 'error' | 'superseded'> {
    const generation = (loadGenerations.get(sessionId) ?? 0) + 1;
    loadGenerations.set(sessionId, generation);
    loadingBySession.value[sessionId] = true;
    errorBySession.value[sessionId] = null;
    try {
      const jobs = await getClientApi().listCronJobs(sessionId);
      if (loadGenerations.get(sessionId) !== generation) return 'superseded';
      jobsBySession.value[sessionId] = jobs;
      loadingBySession.value[sessionId] = false;
      return 'applied';
    } catch (err) {
      if (loadGenerations.get(sessionId) !== generation) return 'superseded';
      loadingBySession.value[sessionId] = false;
      errorBySession.value[sessionId] = errorText(err);
      return 'error';
    }
  }

  function removeLocalJob(sessionId: string, jobId: string): void {
    loadGenerations.set(sessionId, (loadGenerations.get(sessionId) ?? 0) + 1);
    jobsBySession.value[sessionId] = jobsOf(sessionId).filter((item) => item.id !== jobId);
    loadingBySession.value[sessionId] = false;
    errorBySession.value[sessionId] = null;
  }

  async function deleteCronJob(sessionId: string, jobId: string): Promise<void> {
    const key = `${sessionId}:${jobId}`;
    const request = Symbol('deleteCronJob');
    deleteRequests.set(key, request);
    busyJobs.value[key] = true;
    try {
      try {
        await getClientApi().deleteCronJob(sessionId, jobId);
      } catch (err) {
        if (!isDaemonApiError(err) || err.code !== CRON_JOB_NOT_FOUND_CODE) throw err;
        if (deleteRequests.get(key) !== request) return;
        removeLocalJob(sessionId, jobId);
        await loadCronJobs(sessionId);
        return;
      }
      if (deleteRequests.get(key) !== request) return;
      removeLocalJob(sessionId, jobId);
    } finally {
      if (deleteRequests.get(key) === request) {
        deleteRequests.delete(key);
        delete busyJobs.value[key];
      }
    }
  }

  function $resetSession(sessionId: string): void {
    loadGenerations.set(sessionId, (loadGenerations.get(sessionId) ?? 0) + 1);
    wsSyncedSessions.delete(sessionId);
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
    loadGenerations.clear();
    deleteRequests.clear();
    wsSyncedSessions.clear();
  }

  return {
    jobsBySession,
    loadingBySession,
    errorBySession,
    jobsOf,
    isLoading,
    errorOf,
    isJobBusy,
    isWsSynced,
    applyCronFrame,
    loadCronJobs,
    deleteCronJob,
    $resetSession,
    resetCron,
  };
});

export function cronStore() {
  return useCronStore(clientPinia);
}
