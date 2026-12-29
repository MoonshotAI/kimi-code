import { createPinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AppWorktree, RemoveWorktreeResult, WorktreeList } from '../../../src/renderer/core/api';
import { STORAGE_KEYS, WORKTREE_DISK_REMINDER_STEP_BYTES as GB } from '../../../src/renderer/core/lib';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import {
  WORKTREE_SIZE_BACKFILL_DELAY_MS,
  WORKTREE_SIZE_BACKFILL_MAX_ATTEMPTS,
  useWorktreesStore,
} from '../../../src/renderer/client/stores/worktrees';
import { appWorktree, memoryStorage, worktreeRemoveFailed } from '../../../src/renderer/client/testing/worktreeFixtures';
import { whenRemovalsSettled as settled, worktreeManageApi } from '../../../src/renderer/client/testing/worktreeManageFixtures';

const api = worktreeManageApi();

function item(name: string, overrides: Partial<AppWorktree> = {}): AppWorktree {
  return appWorktree(name, { sizeBytes: GB, ...overrides });
}

function list(items: AppWorktree[], totalSizeBytes?: number): WorktreeList {
  return { items, totalSizeBytes };
}

function freshStore() {
  return useWorktreesStore(createPinia());
}

async function loadedStore() {
  const store = freshStore();
  await store.load();
  return store;
}

function waitFor(check: () => void): Promise<void> {
  return vi.waitFor(check, { interval: 1 });
}

function states(store: ReturnType<typeof freshStore>): string[] {
  return store.removals.map((entry) => entry.state);
}

let storage: Map<string, string>;

beforeEach(() => {
  storage = new Map();
  vi.stubGlobal('localStorage', memoryStorage(storage));
  for (const mock of Object.values(api)) mock.mockReset();
  api.listWorktrees.mockResolvedValue(list([item('a'), item('b'), item('c')], 3 * GB));
  api.removeWorktree.mockResolvedValue({ removed: true, branchDeleted: false });
  initClientApi(createFakeKimiWebApi(api as never));
  setKimiClientDeps({ t: (key) => key });
});

afterEach(() => {
  resetClientApi();
  resetKimiClientDeps();
  vi.useRealTimers();
});

describe('worktree list', () => {
  it('asks for fresh sizes only on an explicit refresh', async () => {
    const store = await loadedStore();
    expect(api.listWorktrees).toHaveBeenLastCalledWith(undefined);

    const pending = Promise.withResolvers<WorktreeList>();
    api.listWorktrees.mockReturnValueOnce(pending.promise);
    const refreshed = store.refreshSizes();
    expect(store.refreshingSizes).toBe(true);
    expect(api.listWorktrees).toHaveBeenLastCalledWith({ refreshSizes: true });
    pending.resolve(list([item('a')], 9 * GB));
    await refreshed;

    expect(store.refreshingSizes).toBe(false);
    expect(store.totalSizeBytes).toBe(9 * GB);
  });

  it('keeps the previous list and the raw error when loading fails', async () => {
    const store = await loadedStore();
    api.listWorktrees.mockRejectedValueOnce(new Error('offline'));

    expect(await store.load()).toBe(false);

    expect(store.items).toHaveLength(3);
    expect(store.loadError).toBe('offline');
  });

  it('re-fetches the list while sizes are still being computed, a bounded number of times', async () => {
    vi.useFakeTimers();
    api.listWorktrees.mockResolvedValue({ items: [item('a', { sizeBytes: undefined })] });
    const store = await loadedStore();
    expect(api.listWorktrees).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(WORKTREE_SIZE_BACKFILL_DELAY_MS);
    expect(api.listWorktrees).toHaveBeenCalledTimes(2);
    expect(api.listWorktrees).toHaveBeenLastCalledWith(undefined);

    await vi.advanceTimersByTimeAsync(WORKTREE_SIZE_BACKFILL_DELAY_MS * (WORKTREE_SIZE_BACKFILL_MAX_ATTEMPTS + 3));
    expect(api.listWorktrees).toHaveBeenCalledTimes(1 + WORKTREE_SIZE_BACKFILL_MAX_ATTEMPTS);
    expect(store.sizesPending).toBe(false);
    expect(store.items[0]?.sizeStatus).toBe('failed');
  });

  it('marks only unresolved legacy placeholders as failed when bounded polling exhausts', async () => {
    vi.useFakeTimers();
    api.listWorktrees.mockResolvedValue({
      items: [item('a'), item('b', { sizeBytes: undefined })],
    });
    const store = await loadedStore();

    await vi.advanceTimersByTimeAsync(WORKTREE_SIZE_BACKFILL_DELAY_MS * (WORKTREE_SIZE_BACKFILL_MAX_ATTEMPTS + 1));

    expect(store.sizesPending).toBe(false);
    expect(store.items[0]).toMatchObject({ name: 'a', sizeBytes: GB });
    expect(store.items[0]?.sizeStatus).toBeUndefined();
    expect(store.items[1]).toMatchObject({ name: 'b', sizeStatus: 'failed' });
    expect(store.totalSizeBytes).toBe(GB);
  });

  it('reminds from the known byte sum when legacy polling exhausts above the threshold', async () => {
    vi.useFakeTimers();
    api.listWorktrees.mockResolvedValue({
      items: [item('known', { sizeBytes: 6 * GB }), item('slow', { sizeBytes: undefined })],
    });
    const store = freshStore();
    const release = store.acquireSizeBackfill();

    expect(await store.checkDiskUsageReminder()).toBeNull();
    expect(store.totalSizeBytes).toBeUndefined();

    await vi.advanceTimersByTimeAsync(WORKTREE_SIZE_BACKFILL_DELAY_MS * (WORKTREE_SIZE_BACKFILL_MAX_ATTEMPTS + 1));

    expect(store.sizesPending).toBe(false);
    expect(store.items[1]?.sizeStatus).toBe('failed');
    expect(store.totalSizeBytes).toBe(6 * GB);
    expect(await store.checkDiskUsageReminder()).toBe(6 * GB);
    release();
  });

  it('stops re-fetching once every size is known', async () => {
    vi.useFakeTimers();
    api.listWorktrees
      .mockResolvedValueOnce({ items: [item('a', { sizeBytes: undefined })] })
      .mockResolvedValue({ items: [item('a')], totalSizeBytes: GB });
    const store = await loadedStore();

    await vi.advanceTimersByTimeAsync(WORKTREE_SIZE_BACKFILL_DELAY_MS * 4);

    expect(api.listWorktrees).toHaveBeenCalledTimes(2);
    expect(store.items[0]?.sizeBytes).toBe(GB);
    expect(store.totalSizeBytes).toBe(GB);
  });

  it('keeps the cached list visible while revalidating in the background', async () => {
    const store = await loadedStore();
    const pending = Promise.withResolvers<WorktreeList>();
    api.listWorktrees.mockReturnValueOnce(pending.promise);

    const revalidating = store.load();
    expect(store.loaded).toBe(true);
    expect(store.items.map((entry) => entry.name)).toEqual(['a', 'b', 'c']);

    pending.resolve(list([item('a'), item('b')], 2 * GB));
    await revalidating;
    expect(store.items.map((entry) => entry.name)).toEqual(['a', 'b']);
  });

  it('polls while explicit size statuses are pending or measuring and stops once settled', async () => {
    vi.useFakeTimers();
    api.listWorktrees
      .mockResolvedValueOnce({
        items: [
          item('a', { sizeBytes: undefined, sizeStatus: 'measuring' }),
          item('b', { sizeBytes: undefined, sizeStatus: 'pending' }),
        ],
      })
      .mockResolvedValueOnce({
        items: [
          item('a', { sizeStatus: 'ready' }),
          item('b', { sizeBytes: undefined, sizeStatus: 'measuring' }),
        ],
      })
      .mockResolvedValue({
        items: [item('a', { sizeStatus: 'ready' }), item('b', { sizeStatus: 'ready' })],
        totalSizeBytes: 2 * GB,
      });
    const store = await loadedStore();
    expect(store.sizesPending).toBe(true);

    await vi.advanceTimersByTimeAsync(WORKTREE_SIZE_BACKFILL_DELAY_MS);
    expect(api.listWorktrees).toHaveBeenCalledTimes(2);
    expect(store.sizesPending).toBe(true);

    await vi.advanceTimersByTimeAsync(WORKTREE_SIZE_BACKFILL_DELAY_MS);
    expect(api.listWorktrees).toHaveBeenCalledTimes(3);
    expect(store.sizesPending).toBe(false);
    expect(store.totalSizeBytes).toBe(2 * GB);

    await vi.advanceTimersByTimeAsync(WORKTREE_SIZE_BACKFILL_DELAY_MS * 10);
    expect(api.listWorktrees).toHaveBeenCalledTimes(3);
  });

  it('stops polling when a size measurement fails instead of retrying forever', async () => {
    vi.useFakeTimers();
    api.listWorktrees
      .mockResolvedValueOnce({ items: [item('a', { sizeBytes: undefined, sizeStatus: 'measuring' })] })
      .mockResolvedValue({ items: [item('a', { sizeBytes: undefined, sizeStatus: 'failed' })] });
    const store = await loadedStore();

    await vi.advanceTimersByTimeAsync(WORKTREE_SIZE_BACKFILL_DELAY_MS * 10);

    expect(api.listWorktrees).toHaveBeenCalledTimes(2);
    expect(store.sizesPending).toBe(false);
    expect(store.items[0]?.sizeStatus).toBe('failed');
  });

  it('stops background size polling when the consumer leaves and resumes on refresh', async () => {
    vi.useFakeTimers();
    api.listWorktrees.mockResolvedValue({ items: [item('a', { sizeBytes: undefined, sizeStatus: 'pending' })] });
    const store = freshStore();
    const release = store.acquireSizeBackfill();
    await store.load();

    release();
    await vi.advanceTimersByTimeAsync(WORKTREE_SIZE_BACKFILL_DELAY_MS * 3);
    expect(api.listWorktrees).toHaveBeenCalledTimes(1);

    const reopen = store.acquireSizeBackfill();
    await store.refreshSizes();
    expect(api.listWorktrees).toHaveBeenLastCalledWith({ refreshSizes: true });
    await vi.advanceTimersByTimeAsync(WORKTREE_SIZE_BACKFILL_DELAY_MS);
    expect(api.listWorktrees).toHaveBeenCalledTimes(3);
    expect(api.listWorktrees).toHaveBeenLastCalledWith(undefined);
    reopen();
  });

  it('does not rearm size polling when an in-flight load resolves after the consumer leaves', async () => {
    vi.useFakeTimers();
    const pending = Promise.withResolvers<WorktreeList>();
    api.listWorktrees.mockReturnValueOnce(pending.promise);
    const store = freshStore();

    const loading = store.load();
    store.stopSizeBackfill();
    pending.resolve({ items: [item('a', { sizeBytes: undefined, sizeStatus: 'pending' })] });
    await loading;

    await vi.advanceTimersByTimeAsync(WORKTREE_SIZE_BACKFILL_DELAY_MS * 3);
    expect(api.listWorktrees).toHaveBeenCalledTimes(1);

    api.listWorktrees.mockResolvedValue({ items: [item('a', { sizeBytes: undefined, sizeStatus: 'measuring' })] });
    await store.load();
    await vi.advanceTimersByTimeAsync(WORKTREE_SIZE_BACKFILL_DELAY_MS * 3);
    expect(api.listWorktrees).toHaveBeenCalledTimes(2);

    const release = store.acquireSizeBackfill();
    await vi.advanceTimersByTimeAsync(WORKTREE_SIZE_BACKFILL_DELAY_MS);
    expect(api.listWorktrees).toHaveBeenCalledTimes(3);
    expect(api.listWorktrees).toHaveBeenLastCalledWith(undefined);
    release();
  });

  it('re-enables size backfill when a reminder check shares an in-flight initial load', async () => {
    vi.useFakeTimers();
    const pending = Promise.withResolvers<WorktreeList>();
    api.listWorktrees.mockReturnValueOnce(pending.promise);
    const store = freshStore();

    const loading = store.load();
    store.stopSizeBackfill();
    const release = store.acquireSizeBackfill();
    const reminder = store.checkDiskUsageReminder();
    pending.resolve({ items: [item('a', { sizeBytes: undefined, sizeStatus: 'pending' })] });
    await loading;
    expect(await reminder).toBeNull();

    api.listWorktrees.mockResolvedValue({
      items: [item('a', { sizeBytes: 6 * GB, sizeStatus: 'ready' })],
      totalSizeBytes: 6 * GB,
    });
    await vi.advanceTimersByTimeAsync(WORKTREE_SIZE_BACKFILL_DELAY_MS);
    expect(api.listWorktrees).toHaveBeenCalledTimes(2);
    expect(await store.checkDiskUsageReminder()).toBe(6 * GB);
    release();
  });

  it('keeps polling until every size consumer releases its lease', async () => {
    vi.useFakeTimers();
    api.listWorktrees.mockResolvedValue({ items: [item('a', { sizeBytes: undefined, sizeStatus: 'pending' })] });
    const store = await loadedStore();

    const releaseReminder = store.acquireSizeBackfill();
    const releasePanel = store.acquireSizeBackfill();
    releasePanel();
    await vi.advanceTimersByTimeAsync(WORKTREE_SIZE_BACKFILL_DELAY_MS);
    expect(api.listWorktrees).toHaveBeenCalledTimes(2);

    releasePanel();
    await vi.advanceTimersByTimeAsync(WORKTREE_SIZE_BACKFILL_DELAY_MS);
    expect(api.listWorktrees).toHaveBeenCalledTimes(3);

    releaseReminder();
    await vi.advanceTimersByTimeAsync(WORKTREE_SIZE_BACKFILL_DELAY_MS * 3);
    expect(api.listWorktrees).toHaveBeenCalledTimes(3);
  });

  it('resumes pending size polling when a consumer acquires a lease after polling stopped', async () => {
    vi.useFakeTimers();
    api.listWorktrees.mockResolvedValue({ items: [item('a', { sizeBytes: undefined, sizeStatus: 'pending' })] });
    const store = await loadedStore();

    store.stopSizeBackfill();
    await vi.advanceTimersByTimeAsync(WORKTREE_SIZE_BACKFILL_DELAY_MS * 2);
    expect(api.listWorktrees).toHaveBeenCalledTimes(1);

    const release = store.acquireSizeBackfill();
    await vi.advanceTimersByTimeAsync(WORKTREE_SIZE_BACKFILL_DELAY_MS);
    expect(api.listWorktrees).toHaveBeenCalledTimes(2);

    release();
    await vi.advanceTimersByTimeAsync(WORKTREE_SIZE_BACKFILL_DELAY_MS * 2);
    expect(api.listWorktrees).toHaveBeenCalledTimes(2);
  });
});

describe('worktree removal queue', () => {
  it('deletes one worktree at a time in order', async () => {
    const first = Promise.withResolvers<RemoveWorktreeResult>();
    const second = Promise.withResolvers<RemoveWorktreeResult>();
    api.removeWorktree.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const store = await loadedStore();

    store.enqueueRemovals([{ path: '/wt/a', deleteBranch: true }, { path: '/wt/b' }]);

    expect(store.removals.map((entry) => [entry.path, entry.state])).toEqual([['/wt/a', 'deleting'], ['/wt/b', 'waiting']]);
    expect(store.removals[0]).toMatchObject({ name: 'a', branch: 'kimi/a', deleteBranch: true });
    expect(api.removeWorktree).toHaveBeenCalledExactlyOnceWith({ path: '/wt/a', deleteBranch: true });

    first.resolve({ removed: true, branchDeleted: true });
    await waitFor(() => expect(store.removalFor('/wt/b')?.state).toBe('deleting'));
    expect(store.removalFor('/wt/a')).toMatchObject({ state: 'deleted', branchDeleted: true });
    expect(api.removeWorktree).toHaveBeenLastCalledWith({ path: '/wt/b', deleteBranch: false });

    second.resolve({ removed: true, branchDeleted: false });
    await settled(store);
    expect(states(store)).toEqual(['deleted', 'deleted']);
  });

  it('removes deleted worktrees from the list and reloads it when the queue drains', async () => {
    const store = await loadedStore();
    api.listWorktrees.mockResolvedValueOnce(list([item('c')], GB));

    store.enqueueRemovals([{ path: '/wt/a' }, { path: '/wt/b' }]);
    await waitFor(() => expect(states(store)).toEqual(['deleted', 'deleted']));
    expect(store.items.map((entry) => entry.path)).toEqual(['/wt/c']);
    expect(store.totalSizeBytes).toBe(GB);
    await waitFor(() => expect(api.listWorktrees).toHaveBeenCalledTimes(2));
  });

  it('keeps the failure reason and raw output in memory and carries on with the rest', async () => {
    api.removeWorktree
      .mockRejectedValueOnce(worktreeRemoveFailed('in_use', 'fatal: worktree is locked'))
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce({ removed: true, branchDeleted: false });
    const store = await loadedStore();
    api.listWorktrees.mockResolvedValueOnce(list([item('a'), item('b')], 2 * GB));

    store.enqueueRemovals([{ path: '/wt/a' }, { path: '/wt/b' }, { path: '/wt/c' }]);
    await settled(store);

    expect(store.removalFor('/wt/a')).toMatchObject({ state: 'failed', reason: 'in_use', output: 'fatal: worktree is locked' });
    expect(store.removalFor('/wt/b')).toMatchObject({ state: 'failed', reason: 'unknown', output: 'network down' });
    expect(store.removalFor('/wt/c')).toMatchObject({ state: 'deleted' });
    expect(store.items.map((entry) => entry.path)).toEqual(['/wt/a', '/wt/b']);
    expect([...storage.keys()]).toEqual([]);
  });

  it('retries failed removals, all of them or only the chosen ones', async () => {
    api.removeWorktree
      .mockRejectedValueOnce(worktreeRemoveFailed('session_busy', 'session running'))
      .mockRejectedValueOnce(worktreeRemoveFailed('unknown', 'boom'));
    const store = await loadedStore();
    store.enqueueRemovals([{ path: '/wt/a' }, { path: '/wt/b' }]);
    await settled(store);
    expect(states(store)).toEqual(['failed', 'failed']);

    store.retryFailedRemovals(['/wt/b']);
    await settled(store);
    expect(store.removalFor('/wt/a')?.state).toBe('failed');
    expect(store.removalFor('/wt/b')).toMatchObject({ state: 'deleted', reason: undefined, output: undefined });

    store.retryFailedRemovals();
    await settled(store);
    expect(states(store)).toEqual(['deleted', 'deleted']);
  });

  it('sends the size of the retried subset as the batch count', async () => {
    api.removeWorktree.mockRejectedValueOnce(worktreeRemoveFailed('unknown', 'boom'));
    const store = await loadedStore();
    store.enqueueRemovals(['/wt/a', '/wt/b', '/wt/c'].map((path) => ({ path, batchCount: 3 })));
    await settled(store);
    expect(api.removeWorktree).toHaveBeenCalledWith({ path: '/wt/a', deleteBranch: false, batchCount: 3 });
    expect(store.removalFor('/wt/a')?.state).toBe('failed');

    store.retryFailedRemovals(['/wt/a']);
    await settled(store);
    expect(store.removalFor('/wt/a')?.state).toBe('deleted');
    expect(api.removeWorktree).toHaveBeenLastCalledWith({ path: '/wt/a', deleteBranch: false, batchCount: 1 });
  });

  it('keeps running without any consumer and accepts more work while busy', async () => {
    const first = Promise.withResolvers<RemoveWorktreeResult>();
    api.removeWorktree.mockReturnValueOnce(first.promise);
    const store = await loadedStore();

    store.enqueueRemovals([{ path: '/wt/a' }]);
    store.enqueueRemovals([{ path: '/wt/a' }, { path: '/wt/b' }]);
    expect(store.removals.map((entry) => [entry.path, entry.state])).toEqual([['/wt/a', 'deleting'], ['/wt/b', 'waiting']]);

    first.resolve({ removed: true, branchDeleted: false });
    await settled(store);
    expect(api.removeWorktree).toHaveBeenCalledTimes(2);
    expect(states(store)).toEqual(['deleted', 'deleted']);
  });

  it('keeps a failed session removal with the session name for this run', async () => {
    const store = await loadedStore();

    store.recordSessionRemovalFailure({
      path: '/wt/a',
      sessionTitle: 'Hello',
      reason: 'in_use',
      output: 'Directory not empty',
    });

    expect(store.removalFor('/wt/a')).toMatchObject({
      name: 'a',
      branch: 'kimi/a',
      state: 'failed',
      reason: 'in_use',
      output: 'Directory not empty',
    });
    expect(store.deletedSessionTitles).toEqual({ '/wt/a': 'Hello' });

    store.dismissRemovals(['/wt/a'], ['failed']);
    expect(store.removals).toEqual([]);
    expect(store.deletedSessionTitles).toEqual({ '/wt/a': 'Hello' });

    store.enqueueRemovals([{ path: '/wt/a' }]);
    await settled(store);
    expect(store.deletedSessionTitles).toEqual({});
  });

  it('only dismisses finished removals in the requested states', async () => {
    const store = await loadedStore();
    const slow = Promise.withResolvers<RemoveWorktreeResult>();
    api.removeWorktree
      .mockRejectedValueOnce(worktreeRemoveFailed('in_use', 'busy'))
      .mockReturnValueOnce(slow.promise);
    store.enqueueRemovals([{ path: '/wt/a' }, { path: '/wt/b' }, { path: '/wt/c' }]);
    await waitFor(() => expect(store.removalFor('/wt/b')?.state).toBe('deleting'));

    store.dismissRemovals(['/wt/a', '/wt/b', '/wt/c'], ['deleted']);
    expect(store.removals.map((entry) => entry.state)).toEqual(['failed', 'deleting', 'waiting']);

    store.dismissRemovals(['/wt/a', '/wt/b', '/wt/c']);
    expect(store.removals.map((entry) => entry.state)).toEqual(['deleting', 'waiting']);

    slow.resolve({ removed: true, branchDeleted: false });
    await settled(store);
  });
});

describe('worktree disk reminder', () => {
  it('does not count a canceled legacy poll timer toward the backfill attempt limit', async () => {
    vi.useFakeTimers();
    api.listWorktrees.mockResolvedValue({ items: [item('a', { sizeBytes: undefined })] });
    const store = freshStore();
    const releasePanel = store.acquireSizeBackfill();
    await store.load();
    expect(api.listWorktrees).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(WORKTREE_SIZE_BACKFILL_DELAY_MS * (WORKTREE_SIZE_BACKFILL_MAX_ATTEMPTS - 1));
    expect(api.listWorktrees).toHaveBeenCalledTimes(WORKTREE_SIZE_BACKFILL_MAX_ATTEMPTS);
    expect(store.sizesPending).toBe(true);

    releasePanel();
    await vi.advanceTimersByTimeAsync(WORKTREE_SIZE_BACKFILL_DELAY_MS);
    expect(api.listWorktrees).toHaveBeenCalledTimes(WORKTREE_SIZE_BACKFILL_MAX_ATTEMPTS);
    expect(store.sizesPending).toBe(true);

    api.listWorktrees.mockResolvedValue(list([item('a', { sizeBytes: 6 * GB })], 6 * GB));
    const releaseReminder = store.acquireSizeBackfill();
    expect(store.items[0]?.sizeStatus).toBeUndefined();
    expect(store.sizesPending).toBe(true);
    expect(await store.checkDiskUsageReminder()).toBe(6 * GB);
    expect(api.listWorktrees).toHaveBeenCalledTimes(WORKTREE_SIZE_BACKFILL_MAX_ATTEMPTS + 1);
    expect(store.items[0]?.sizeStatus).toBeUndefined();
    expect(store.totalSizeBytes).toBe(6 * GB);
    releaseReminder();
  });

  it('still executes the remaining legacy poll when a consumer re-acquires after a canceled timer', async () => {
    vi.useFakeTimers();
    api.listWorktrees.mockResolvedValue({ items: [item('a', { sizeBytes: undefined })] });
    const store = freshStore();
    const releasePanel = store.acquireSizeBackfill();
    await store.load();

    await vi.advanceTimersByTimeAsync(WORKTREE_SIZE_BACKFILL_DELAY_MS * (WORKTREE_SIZE_BACKFILL_MAX_ATTEMPTS - 1));
    expect(api.listWorktrees).toHaveBeenCalledTimes(WORKTREE_SIZE_BACKFILL_MAX_ATTEMPTS);
    releasePanel();
    await vi.advanceTimersByTimeAsync(WORKTREE_SIZE_BACKFILL_DELAY_MS);
    expect(store.sizesPending).toBe(true);

    api.listWorktrees.mockResolvedValue(list([item('a', { sizeBytes: 6 * GB })], 6 * GB));
    const releaseReminder = store.acquireSizeBackfill();
    await vi.advanceTimersByTimeAsync(WORKTREE_SIZE_BACKFILL_DELAY_MS);
    expect(api.listWorktrees).toHaveBeenCalledTimes(WORKTREE_SIZE_BACKFILL_MAX_ATTEMPTS + 1);
    expect(store.items[0]?.sizeStatus).toBeUndefined();
    expect(store.totalSizeBytes).toBe(6 * GB);
    expect(await store.checkDiskUsageReminder()).toBe(6 * GB);
    releaseReminder();
  });

  it('resumes size backfill when the reminder consumer sees pending sizes after settings stopped polling', async () => {
    vi.useFakeTimers();
    api.listWorktrees
      .mockResolvedValueOnce({ items: [item('a', { sizeBytes: undefined, sizeStatus: 'measuring' })] })
      .mockResolvedValueOnce({ items: [item('a', { sizeBytes: undefined, sizeStatus: 'measuring' })] })
      .mockResolvedValue({ items: [item('a', { sizeBytes: 6 * GB, sizeStatus: 'ready' })], totalSizeBytes: 6 * GB });
    const store = await loadedStore();

    store.stopSizeBackfill();
    await vi.advanceTimersByTimeAsync(WORKTREE_SIZE_BACKFILL_DELAY_MS * 3);
    expect(api.listWorktrees).toHaveBeenCalledTimes(1);

    const release = store.acquireSizeBackfill();
    expect(await store.checkDiskUsageReminder()).toBeNull();
    expect(api.listWorktrees).toHaveBeenCalledTimes(2);
    expect(store.totalSizeBytes).toBeUndefined();

    await vi.advanceTimersByTimeAsync(WORKTREE_SIZE_BACKFILL_DELAY_MS);
    expect(api.listWorktrees).toHaveBeenCalledTimes(3);
    expect(store.totalSizeBytes).toBe(6 * GB);
    expect(await store.checkDiskUsageReminder()).toBe(6 * GB);
    expect(api.listWorktrees).toHaveBeenCalledTimes(3);
    release();
  });

  it('reminds once at the threshold and persists the reminded level', async () => {
    api.listWorktrees.mockResolvedValueOnce(list([], 5.4 * GB));
    const store = freshStore();

    expect(await store.checkDiskUsageReminder()).toBe(5.4 * GB);
    expect(api.listWorktrees).toHaveBeenCalledTimes(1);
    store.markDiskUsageReminded();

    expect(store.shouldRemindDiskUsage).toBe(false);
    expect(await store.checkDiskUsageReminder()).toBeNull();
    expect(storage.get(STORAGE_KEYS.worktreeDiskRemindedLevel)).toBe('5');
  });

  it('reminds again for each additional gigabyte, also after a restart', async () => {
    storage.set(STORAGE_KEYS.worktreeDiskRemindedLevel, '5');
    api.listWorktrees.mockResolvedValueOnce(list([], 5.9 * GB));
    const store = freshStore();
    expect(await store.checkDiskUsageReminder()).toBeNull();

    api.listWorktrees.mockResolvedValueOnce(list([], 6.1 * GB));
    await store.load();
    expect(store.shouldRemindDiskUsage).toBe(true);
    store.markDiskUsageReminded();
    expect(storage.get(STORAGE_KEYS.worktreeDiskRemindedLevel)).toBe('6');
  });

  it('resets once usage drops below the threshold', async () => {
    storage.set(STORAGE_KEYS.worktreeDiskRemindedLevel, '7');
    api.listWorktrees.mockResolvedValueOnce(list([], 4 * GB));
    const store = await loadedStore();

    expect(store.lastRemindedLevel).toBe(0);
    expect(storage.get(STORAGE_KEYS.worktreeDiskRemindedLevel)).toBe('0');

    api.listWorktrees.mockResolvedValueOnce(list([], 5 * GB));
    await store.load();
    expect(store.shouldRemindDiskUsage).toBe(true);
  });

  it('shares an in-flight backfill poll instead of starting a duplicate reminder load', async () => {
    vi.useFakeTimers();
    const poll = Promise.withResolvers<WorktreeList>();
    api.listWorktrees
      .mockResolvedValueOnce({ items: [item('a', { sizeBytes: undefined, sizeStatus: 'measuring' })] })
      .mockReturnValueOnce(poll.promise)
      .mockRejectedValueOnce(new Error('duplicate failed'));
    const store = await loadedStore();
    const release = store.acquireSizeBackfill();

    await vi.advanceTimersByTimeAsync(WORKTREE_SIZE_BACKFILL_DELAY_MS);
    expect(api.listWorktrees).toHaveBeenCalledTimes(2);

    const reminder = store.checkDiskUsageReminder();
    expect(api.listWorktrees).toHaveBeenCalledTimes(2);

    poll.resolve({ items: [item('a', { sizeBytes: 6 * GB, sizeStatus: 'ready' })], totalSizeBytes: 6 * GB });
    expect(await reminder).toBe(6 * GB);
    expect(store.loadError).toBeNull();
    release();
  });

  it('shares an in-flight poll on revalidate and fetches again once idle', async () => {
    vi.useFakeTimers();
    const poll = Promise.withResolvers<WorktreeList>();
    api.listWorktrees
      .mockResolvedValueOnce({ items: [item('a', { sizeBytes: undefined, sizeStatus: 'measuring' })] })
      .mockReturnValueOnce(poll.promise)
      .mockResolvedValueOnce(list([item('a')], GB));
    const store = await loadedStore();
    const release = store.acquireSizeBackfill();

    await vi.advanceTimersByTimeAsync(WORKTREE_SIZE_BACKFILL_DELAY_MS);
    expect(api.listWorktrees).toHaveBeenCalledTimes(2);

    const first = store.revalidate();
    const second = store.revalidate();
    expect(api.listWorktrees).toHaveBeenCalledTimes(2);

    poll.resolve({ items: [item('a', { sizeBytes: 6 * GB, sizeStatus: 'ready' })], totalSizeBytes: 6 * GB });
    expect(await first).toBe(true);
    expect(await second).toBe(true);
    expect(store.totalSizeBytes).toBe(6 * GB);

    await store.revalidate();
    expect(api.listWorktrees).toHaveBeenCalledTimes(3);
    expect(store.totalSizeBytes).toBe(GB);
    release();
  });

  it('derives a partial lower bound from ready sizes and preserves the reminded level when the server omits an exact total', async () => {
    storage.set(STORAGE_KEYS.worktreeDiskRemindedLevel, '6');
    api.listWorktrees.mockResolvedValueOnce({
      items: [
        item('known', { sizeBytes: 2 * GB, sizeStatus: 'ready' }),
        item('broken', { sizeBytes: undefined, sizeStatus: 'failed' }),
      ],
    });
    const store = await loadedStore();

    expect(store.totalSizeBytes).toBe(2 * GB);
    expect(store.sizesPartial).toBe(true);
    expect(store.lastRemindedLevel).toBe(6);
    store.markDiskUsageReminded();
    expect(store.lastRemindedLevel).toBe(6);
    expect(storage.get(STORAGE_KEYS.worktreeDiskRemindedLevel)).toBe('6');

    api.listWorktrees.mockResolvedValueOnce(
      list(
        [
          item('known', { sizeBytes: 2 * GB, sizeStatus: 'ready' }),
          item('broken', { sizeBytes: 4 * GB, sizeStatus: 'ready' }),
        ],
        6 * GB,
      ),
    );
    await store.refreshSizes();
    expect(store.totalSizeBytes).toBe(6 * GB);
    expect(store.shouldRemindDiskUsage).toBe(false);
    expect(await store.checkDiskUsageReminder()).toBeNull();
  });

  it('retains the ready-byte lower bound when a backfill poll rejects', async () => {
    vi.useFakeTimers();
    api.listWorktrees
      .mockResolvedValueOnce({
        items: [
          item('known', { sizeBytes: 6 * GB, sizeStatus: 'ready' }),
          item('slow', { sizeBytes: undefined, sizeStatus: 'measuring' }),
        ],
      })
      .mockRejectedValue(new Error('offline'));
    const store = await loadedStore();
    const release = store.acquireSizeBackfill();
    expect(store.totalSizeBytes).toBeUndefined();
    expect(store.sizesPending).toBe(true);

    await vi.advanceTimersByTimeAsync(WORKTREE_SIZE_BACKFILL_DELAY_MS);

    expect(api.listWorktrees).toHaveBeenCalledTimes(2);
    expect(store.loadError).toBe('offline');
    expect(store.sizesPending).toBe(true);
    expect(store.sizesPartial).toBe(true);
    expect(store.totalSizeBytes).toBe(6 * GB);
    expect(store.shouldRemindDiskUsage).toBe(true);
    expect(await store.checkDiskUsageReminder()).toBe(6 * GB);
    expect(api.listWorktrees).toHaveBeenCalledTimes(3);
    release();
  });

  it('excludes superseded sizes of re-measuring worktrees from the partial lower bound when a backfill poll rejects', async () => {
    vi.useFakeTimers();
    api.listWorktrees
      .mockResolvedValueOnce(
        list(
          [
            item('shrank', { sizeBytes: 8 * GB, sizeStatus: 'ready' }),
            item('known', { sizeBytes: 2 * GB, sizeStatus: 'ready' }),
          ],
          10 * GB,
        ),
      )
      .mockResolvedValueOnce({
        items: [
          item('shrank', { sizeBytes: 8 * GB, sizeStatus: 'measuring' }),
          item('known', { sizeBytes: 2 * GB, sizeStatus: 'ready' }),
        ],
      })
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(
        list(
          [
            item('shrank', { sizeBytes: GB, sizeStatus: 'ready' }),
            item('known', { sizeBytes: 6 * GB, sizeStatus: 'ready' }),
          ],
          7 * GB,
        ),
      );
    const store = await loadedStore();
    const release = store.acquireSizeBackfill();

    await store.refreshSizes();
    expect(store.sizesPending).toBe(true);
    await vi.advanceTimersByTimeAsync(WORKTREE_SIZE_BACKFILL_DELAY_MS);

    expect(store.loadError).toBe('offline');
    expect(store.totalSizeBytes).toBe(2 * GB);
    expect(store.shouldRemindDiskUsage).toBe(false);
    store.markDiskUsageReminded();
    expect(store.lastRemindedLevel).toBe(0);

    expect(await store.checkDiskUsageReminder()).toBe(7 * GB);
    expect(store.totalSizeBytes).toBe(7 * GB);
    expect(store.shouldRemindDiskUsage).toBe(true);
    release();
  });

  it('keeps the partial total undefined when only superseded measuring sizes remain after a poll failure', async () => {
    vi.useFakeTimers();
    api.listWorktrees
      .mockResolvedValueOnce({
        items: [item('shrank', { sizeBytes: 8 * GB, sizeStatus: 'measuring' })],
      })
      .mockRejectedValueOnce(new Error('offline'));
    const store = await loadedStore();
    const release = store.acquireSizeBackfill();

    await vi.advanceTimersByTimeAsync(WORKTREE_SIZE_BACKFILL_DELAY_MS);

    expect(store.loadError).toBe('offline');
    expect(store.totalSizeBytes).toBeUndefined();
    expect(store.shouldRemindDiskUsage).toBe(false);
    store.markDiskUsageReminded();
    expect(store.lastRemindedLevel).toBe(0);
    release();
  });

  it('does not subtract superseded measuring bytes from a partial total when removing a worktree', async () => {
    vi.useFakeTimers();
    const postRemoval = Promise.withResolvers<WorktreeList>();
    api.listWorktrees
      .mockResolvedValueOnce({
        items: [
          item('known', { sizeBytes: 6 * GB, sizeStatus: 'ready' }),
          item('shrank', { sizeBytes: 8 * GB, sizeStatus: 'measuring' }),
        ],
      })
      .mockRejectedValueOnce(new Error('offline'))
      .mockReturnValueOnce(postRemoval.promise);
    const store = await loadedStore();
    const release = store.acquireSizeBackfill();
    await vi.advanceTimersByTimeAsync(WORKTREE_SIZE_BACKFILL_DELAY_MS);
    expect(store.totalSizeBytes).toBe(6 * GB);

    store.enqueueRemovals([{ path: '/wt/shrank', deleteBranch: false }]);
    await settled(store);

    expect(store.totalSizeBytes).toBe(6 * GB);
    postRemoval.resolve(list([item('known', { sizeBytes: 6 * GB, sizeStatus: 'ready' })], 6 * GB));
    release();
  });

  it('resets the persisted reminder level when deleting the last failed size leaves an exact list below the threshold', async () => {
    storage.set(STORAGE_KEYS.worktreeDiskRemindedLevel, '6');
    api.listWorktrees
      .mockResolvedValueOnce({
        items: [
          item('known', { sizeBytes: 2 * GB, sizeStatus: 'ready' }),
          item('broken', { sizeBytes: undefined, sizeStatus: 'failed' }),
        ],
      })
      .mockRejectedValueOnce(new Error('offline'));
    const store = await loadedStore();
    expect(store.totalSizeBytes).toBe(2 * GB);
    expect(store.sizesPartial).toBe(true);
    expect(store.lastRemindedLevel).toBe(6);

    store.enqueueRemovals([{ path: '/wt/broken', deleteBranch: false }]);
    await settled(store);

    expect(store.items.map((worktree) => worktree.path)).toEqual(['/wt/known']);
    expect(store.sizesPartial).toBe(false);
    expect(store.loadError).toBe('offline');
    expect(store.totalSizeBytes).toBe(2 * GB);
    expect(store.lastRemindedLevel).toBe(0);
    expect(storage.get(STORAGE_KEYS.worktreeDiskRemindedLevel)).toBe('0');
  });

  it('recomputes the ready-byte total when deleting the last pending row leaves a settled list', async () => {
    api.listWorktrees
      .mockResolvedValueOnce({
        items: [
          item('known', { sizeBytes: 6 * GB, sizeStatus: 'ready' }),
          item('pending', { sizeBytes: undefined, sizeStatus: 'pending' }),
        ],
      })
      .mockRejectedValueOnce(new Error('offline'));
    const store = await loadedStore();
    expect(store.totalSizeBytes).toBeUndefined();
    expect(store.sizesPending).toBe(true);

    store.enqueueRemovals([{ path: '/wt/pending', deleteBranch: false }]);
    await settled(store);
    await waitFor(() => expect(store.loadError).toBe('offline'));

    expect(store.items.map((worktree) => worktree.path)).toEqual(['/wt/known']);
    expect(store.sizesPending).toBe(false);
    expect(store.totalSizeBytes).toBe(6 * GB);
    await expect(store.checkDiskUsageReminder()).resolves.toBe(6 * GB);
  });

  it('resets the persisted reminder level when deleting the only failed size leaves an empty list', async () => {
    storage.set(STORAGE_KEYS.worktreeDiskRemindedLevel, '6');
    api.listWorktrees
      .mockResolvedValueOnce({
        items: [item('broken', { sizeBytes: undefined, sizeStatus: 'failed' })],
      })
      .mockRejectedValueOnce(new Error('offline'));
    const store = await loadedStore();
    expect(store.totalSizeBytes).toBeUndefined();
    expect(store.lastRemindedLevel).toBe(6);

    store.enqueueRemovals([{ path: '/wt/broken', deleteBranch: false }]);
    await settled(store);

    expect(store.items).toEqual([]);
    expect(store.loadError).toBe('offline');
    expect(store.totalSizeBytes).toBe(0);
    expect(store.lastRemindedLevel).toBe(0);
    expect(storage.get(STORAGE_KEYS.worktreeDiskRemindedLevel)).toBe('0');
  });

  it('preserves the reminded level when a failed backfill poll leaves a partial sum below the threshold', async () => {
    vi.useFakeTimers();
    storage.set(STORAGE_KEYS.worktreeDiskRemindedLevel, '6');
    api.listWorktrees
      .mockResolvedValueOnce({
        items: [
          item('known', { sizeBytes: 2 * GB, sizeStatus: 'ready' }),
          item('slow', { sizeBytes: undefined, sizeStatus: 'measuring' }),
        ],
      })
      .mockRejectedValueOnce(new Error('offline'));
    const store = await loadedStore();
    const release = store.acquireSizeBackfill();

    await vi.advanceTimersByTimeAsync(WORKTREE_SIZE_BACKFILL_DELAY_MS);

    expect(store.loadError).toBe('offline');
    expect(store.totalSizeBytes).toBe(2 * GB);
    expect(store.sizesPartial).toBe(true);
    expect(store.lastRemindedLevel).toBe(6);
    expect(storage.get(STORAGE_KEYS.worktreeDiskRemindedLevel)).toBe('6');
    expect(store.shouldRemindDiskUsage).toBe(false);
    release();
  });

  it('waits for an in-flight refresh of a settled cache before checking the disk reminder', async () => {
    const store = await loadedStore();
    expect(store.totalSizeBytes).toBe(3 * GB);
    const refresh = Promise.withResolvers<WorktreeList>();
    api.listWorktrees.mockReturnValueOnce(refresh.promise);
    const refreshing = store.refreshSizes();

    let settled = false;
    const reminder = store.checkDiskUsageReminder().then((value) => {
      settled = true;
      return value;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(api.listWorktrees).toHaveBeenCalledTimes(2);

    refresh.resolve(list([item('a'), item('b'), item('c'), item('d'), item('e'), item('f')], 6 * GB));
    await refreshing;
    expect(await reminder).toBe(6 * GB);
  });

  it('preserves the reminded level when legacy polling exhausts below the threshold', async () => {
    vi.useFakeTimers();
    storage.set(STORAGE_KEYS.worktreeDiskRemindedLevel, '6');
    api.listWorktrees.mockResolvedValue({
      items: [item('known', { sizeBytes: 2 * GB }), item('slow', { sizeBytes: undefined })],
    });
    const store = await loadedStore();

    await vi.advanceTimersByTimeAsync(WORKTREE_SIZE_BACKFILL_DELAY_MS * (WORKTREE_SIZE_BACKFILL_MAX_ATTEMPTS + 1));

    expect(store.items[1]?.sizeStatus).toBe('failed');
    expect(store.totalSizeBytes).toBe(2 * GB);
    expect(store.lastRemindedLevel).toBe(6);
    expect(storage.get(STORAGE_KEYS.worktreeDiskRemindedLevel)).toBe('6');
  });
});
