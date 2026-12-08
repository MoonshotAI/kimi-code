import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CRON_JOB_NOT_FOUND_CODE, DaemonApiError, type AppCronJob, type KimiWebApi } from '@moonshot-ai/app-core/api';
import { initClientApi, resetClientApi } from '../src/client/api';
import { cronStore } from '../src/stores/cron';

function makeJob(id: string, prompt = 'daily'): AppCronJob {
  return {
    id,
    cron: '0 9 * * *',
    prompt,
    recurring: true,
    createdAt: '2026-11-30T01:00:00.000Z',
    lastFiredAt: null,
    nextFireAt: '2026-12-01T01:00:00.000Z',
    stale: false,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const listCronJobs = vi.fn<KimiWebApi['listCronJobs']>();
const deleteCronJob = vi.fn<KimiWebApi['deleteCronJob']>();

beforeEach(() => {
  listCronJobs.mockReset().mockResolvedValue([]);
  deleteCronJob.mockReset().mockResolvedValue(undefined);
  cronStore().resetCron();
  initClientApi({ listCronJobs, deleteCronJob } as never);
});

afterEach(() => {
  resetClientApi();
  cronStore().resetCron();
});

describe('cronStore', () => {
  it('loads jobs per session and isolates sessions', async () => {
    listCronJobs.mockImplementation(async (sid) => (sid === 's1' ? [makeJob('a')] : []));
    await Promise.all([cronStore().loadCronJobs('s1'), cronStore().loadCronJobs('s2')]);
    expect(cronStore().jobsOf('s1').map((job) => job.id)).toEqual(['a']);
    expect(cronStore().jobsOf('s2')).toEqual([]);
    expect(cronStore().jobsOf(null)).toEqual([]);
  });

  it('ignores stale REST responses when a newer WS frame wins', async () => {
    const slow = deferred<AppCronJob[]>();
    listCronJobs.mockReturnValueOnce(slow.promise);
    const pending = cronStore().loadCronJobs('s1');
    expect(cronStore().isLoading('s1')).toBe(true);

    cronStore().applyCronFrame('s1', [makeJob('ws')]);
    slow.resolve([makeJob('stale')]);
    await pending;
    expect(cronStore().jobsOf('s1').map((job) => job.id)).toEqual(['ws']);
    expect(cronStore().errorOf('s1')).toBeNull();
  });

  it('records load errors and clears them on retry', async () => {
    listCronJobs.mockRejectedValueOnce(new Error('boom'));
    await cronStore().loadCronJobs('s1');
    expect(cronStore().errorOf('s1')).toBe('boom');
    expect(cronStore().isLoading('s1')).toBe(false);

    listCronJobs.mockResolvedValueOnce([makeJob('ok')]);
    await cronStore().loadCronJobs('s1');
    expect(cronStore().errorOf('s1')).toBeNull();
    expect(cronStore().jobsOf('s1').map((job) => job.id)).toEqual(['ok']);
  });

  it('removes deleted jobs and tracks per-job busy state', async () => {
    cronStore().applyCronFrame('s1', [makeJob('a'), makeJob('b')]);
    const slowDelete = deferred<void>();
    deleteCronJob.mockReturnValueOnce(slowDelete.promise);
    const deleting = cronStore().deleteCronJob('s1', 'a');
    expect(cronStore().isJobBusy('s1', 'a')).toBe(true);
    slowDelete.resolve();
    await deleting;
    expect(deleteCronJob).toHaveBeenCalledExactlyOnceWith('s1', 'a');
    expect(cronStore().isJobBusy('s1', 'a')).toBe(false);
    expect(cronStore().jobsOf('s1').map((job) => job.id)).toEqual(['b']);
  });

  it('resets a forgotten session without touching other sessions or accepting in-flight loads', async () => {
    const slow = deferred<AppCronJob[]>();
    listCronJobs.mockReturnValueOnce(slow.promise);
    const pending = cronStore().loadCronJobs('s1');
    cronStore().applyCronFrame('s2', [makeJob('keep')]);

    cronStore().$resetSession('s1');
    expect(cronStore().jobsBySession['s1']).toBeUndefined();
    expect(cronStore().isLoading('s1')).toBe(false);

    listCronJobs.mockResolvedValueOnce([makeJob('fresh')]);
    await cronStore().loadCronJobs('s1');
    slow.resolve([makeJob('stale')]);
    await pending;

    expect(cronStore().jobsOf('s1').map((job) => job.id)).toEqual(['fresh']);
    expect(cronStore().jobsOf('s2').map((job) => job.id)).toEqual(['keep']);
  });

  it('does not recreate reset session state when an in-flight delete settles', async () => {
    cronStore().applyCronFrame('s1', [makeJob('a'), makeJob('b')]);
    const slowDelete = deferred<void>();
    deleteCronJob.mockReturnValueOnce(slowDelete.promise);
    const deleting = cronStore().deleteCronJob('s1', 'a');
    expect(cronStore().isJobBusy('s1', 'a')).toBe(true);

    cronStore().$resetSession('s1');
    slowDelete.resolve();
    await deleting;

    expect(cronStore().jobsBySession['s1']).toBeUndefined();
    expect(cronStore().isJobBusy('s1', 'a')).toBe(false);
  });

  it('keeps a newer delete busy when an older delete settles after reset', async () => {
    const first = deferred<void>();
    const second = deferred<void>();
    deleteCronJob.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const firstDelete = cronStore().deleteCronJob('s1', 'a');
    cronStore().$resetSession('s1');
    cronStore().applyCronFrame('s1', [makeJob('a')]);
    const secondDelete = cronStore().deleteCronJob('s1', 'a');

    first.resolve();
    await firstDelete;
    expect(cronStore().isJobBusy('s1', 'a')).toBe(true);

    second.resolve();
    await secondDelete;
    expect(cronStore().isJobBusy('s1', 'a')).toBe(false);
  });

  it('clears busy state when a cron frame arrives before a failed delete', async () => {
    cronStore().applyCronFrame('s1', [makeJob('a'), makeJob('b')]);
    const slowDelete = deferred<void>();
    deleteCronJob.mockReturnValueOnce(slowDelete.promise);
    const deleting = cronStore().deleteCronJob('s1', 'a');
    expect(cronStore().isJobBusy('s1', 'a')).toBe(true);

    cronStore().applyCronFrame('s1', [makeJob('a'), makeJob('b'), makeJob('c')]);
    slowDelete.reject(new Error('delete failed'));
    await expect(deleting).rejects.toThrow('delete failed');

    expect(cronStore().isJobBusy('s1', 'a')).toBe(false);
    expect(cronStore().jobsOf('s1').map((job) => job.id)).toEqual(['a', 'b', 'c']);
  });

  it('removes a deleted job after a concurrent refresh returns the old list', async () => {
    cronStore().applyCronFrame('s1', [makeJob('a'), makeJob('b')]);
    const slowDelete = deferred<void>();
    deleteCronJob.mockReturnValueOnce(slowDelete.promise);
    const deleting = cronStore().deleteCronJob('s1', 'a');
    expect(cronStore().isJobBusy('s1', 'a')).toBe(true);

    listCronJobs.mockResolvedValueOnce([makeJob('a'), makeJob('b')]);
    await cronStore().loadCronJobs('s1');
    expect(cronStore().jobsOf('s1').map((job) => job.id)).toEqual(['a', 'b']);

    slowDelete.resolve();
    await deleting;
    expect(cronStore().isJobBusy('s1', 'a')).toBe(false);
    expect(cronStore().jobsOf('s1').map((job) => job.id)).toEqual(['b']);
  });

  it('ignores an older in-flight cold load that resolves after a successful delete', async () => {
    cronStore().applyCronFrame('s1', [makeJob('a'), makeJob('b')]);
    const slowLoad = deferred<AppCronJob[]>();
    listCronJobs.mockReturnValueOnce(slowLoad.promise);
    const loading = cronStore().loadCronJobs('s1');

    await cronStore().deleteCronJob('s1', 'a');
    expect(cronStore().jobsOf('s1').map((job) => job.id)).toEqual(['b']);
    expect(cronStore().isLoading('s1')).toBe(false);

    slowLoad.resolve([makeJob('a'), makeJob('b')]);
    await loading;
    expect(cronStore().jobsOf('s1').map((job) => job.id)).toEqual(['b']);
  });

  it('clears a stale revalidation error once deleting the last cached job succeeds', async () => {
    listCronJobs.mockResolvedValueOnce([makeJob('a')]);
    await cronStore().loadCronJobs('s1');
    listCronJobs.mockRejectedValueOnce(new Error('network down'));
    await cronStore().loadCronJobs('s1');
    expect(cronStore().errorOf('s1')).toBe('network down');
    expect(cronStore().jobsOf('s1').map((job) => job.id)).toEqual(['a']);

    await cronStore().deleteCronJob('s1', 'a');

    expect(cronStore().jobsOf('s1')).toEqual([]);
    expect(cronStore().errorOf('s1')).toBeNull();
    expect(cronStore().isLoading('s1')).toBe(false);
  });

  it('tracks whether a session list is kept in sync by WS frames until reset', async () => {
    expect(cronStore().isWsSynced('s1')).toBe(false);
    await cronStore().loadCronJobs('s1');
    expect(cronStore().isWsSynced('s1')).toBe(false);

    cronStore().applyCronFrame('s1', [makeJob('a')]);
    expect(cronStore().isWsSynced('s1')).toBe(true);
    await cronStore().loadCronJobs('s1');
    expect(cronStore().isWsSynced('s1')).toBe(true);

    cronStore().$resetSession('s1');
    expect(cronStore().isWsSynced('s1')).toBe(false);
    cronStore().applyCronFrame('s1', [makeJob('a')]);
    cronStore().resetCron();
    expect(cronStore().isWsSynced('s1')).toBe(false);
  });

  it('drops a stale job and revalidates the session when delete reports CRON_JOB_NOT_FOUND', async () => {
    listCronJobs.mockResolvedValueOnce([makeJob('a'), makeJob('b')]);
    await cronStore().loadCronJobs('s1');
    expect(cronStore().isWsSynced('s1')).toBe(false);
    deleteCronJob.mockRejectedValueOnce(new DaemonApiError({
      code: CRON_JOB_NOT_FOUND_CODE,
      msg: 'cron job a does not exist',
      requestId: 'req-1',
    }));
    listCronJobs.mockResolvedValueOnce([]);

    await cronStore().deleteCronJob('s1', 'a');

    expect(cronStore().jobsOf('s1')).toEqual([]);
    expect(listCronJobs).toHaveBeenCalledTimes(2);
    expect(listCronJobs).toHaveBeenLastCalledWith('s1');
    expect(cronStore().isJobBusy('s1', 'a')).toBe(false);
  });

  it('does not reload a session reset while a missing-job delete was in flight', async () => {
    cronStore().applyCronFrame('s1', [makeJob('a')]);
    const slowDelete = deferred<void>();
    deleteCronJob.mockReturnValueOnce(slowDelete.promise);
    const deleting = cronStore().deleteCronJob('s1', 'a');

    cronStore().$resetSession('s1');
    slowDelete.reject(new DaemonApiError({
      code: CRON_JOB_NOT_FOUND_CODE,
      msg: 'cron job a does not exist',
      requestId: 'req-2',
    }));
    await deleting;

    expect(cronStore().jobsBySession['s1']).toBeUndefined();
    expect(listCronJobs).not.toHaveBeenCalled();
  });
});
