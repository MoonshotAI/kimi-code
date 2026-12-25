import { CRON_JOB_NOT_FOUND_CODE, isDaemonApiError } from '../../core/api';
import { getClientApi } from '../client/api';
import { cronStore } from '../stores/cron';

export function useSessionCronActions() {
  async function loadCronJobs(sessionId: string): Promise<'applied' | 'error' | 'superseded'> {
    const store = cronStore();
    const generation = store.beginLoad(sessionId);
    try {
      const jobs = await getClientApi().listCronJobs(sessionId);
      return store.completeLoad(sessionId, generation, jobs);
    } catch (err) {
      return store.failLoad(sessionId, generation, err);
    }
  }

  async function deleteCronJob(sessionId: string, jobId: string): Promise<void> {
    const store = cronStore();
    const request = store.beginDelete(sessionId, jobId);
    try {
      try {
        await getClientApi().deleteCronJob(sessionId, jobId);
      } catch (err) {
        if (!isDaemonApiError(err) || err.code !== CRON_JOB_NOT_FOUND_CODE) throw err;
        if (!store.isCurrentDelete(sessionId, jobId, request)) return;
        store.removeLocalJob(sessionId, jobId);
        await loadCronJobs(sessionId);
        return;
      }
      if (!store.isCurrentDelete(sessionId, jobId, request)) return;
      store.removeLocalJob(sessionId, jobId);
    } finally {
      store.endDelete(sessionId, jobId, request);
    }
  }

  return {
    loadCronJobs,
    deleteCronJob,
  };
}
