import { computed, ref } from 'vue';
import { defineStore } from 'pinia';

import {
  worktreeRemoveFailure,
  type AppWorktree,
  type WorktreeInspection,
  type WorktreeRemoveFailureReason,
} from '../../core/api';
import {
  STORAGE_KEYS,
  groupWorktreesByProject,
  nextWorktreeDiskRemindedLevel,
  safeGetString,
  safeSetString,
  shouldRemindWorktreeDisk,
  type WorktreeProjectGroup,
} from '../../core/lib';
import { getClientApi } from '../client/api';
import { isLiveProjectWorktree, worktreeSizePending } from '../lib/worktreeManage';
import { clientPinia } from './pinia';

export type WorktreeRemovalState = 'waiting' | 'deleting' | 'deleted' | 'failed';

export interface WorktreeRemovalItem {
  path: string;
  name: string;
  branch?: string;
  deleteBranch: boolean;
  state: WorktreeRemovalState;
  reason?: WorktreeRemoveFailureReason;
  output?: string;
  branchDeleted?: boolean;
  batchCount?: number;
}

export interface WorktreeSessionRemovalFailure {
  path: string;
  sessionTitle: string;
  branch?: string;
  deleteBranch?: boolean;
  reason?: WorktreeRemoveFailureReason;
  output?: string;
}

export interface WorktreeRemovalRequest {
  path: string;
  deleteBranch?: boolean;
  batchCount?: number;
}

export const WORKTREE_SIZE_BACKFILL_DELAY_MS = 2000;

export const WORKTREE_SIZE_BACKFILL_MAX_ATTEMPTS = 5;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function loadRemindedLevel(): number {
  const raw = Number(safeGetString(STORAGE_KEYS.worktreeDiskRemindedLevel));
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0;
}

function hasReadySizeBytes(item: AppWorktree): item is AppWorktree & { sizeBytes: number } {
  return item.sizeBytes !== undefined && (item.sizeStatus === undefined || item.sizeStatus === 'ready');
}

function knownSizeBytes(list: readonly AppWorktree[]): number | undefined {
  let sum: number | undefined;
  for (const item of list) {
    if (!hasReadySizeBytes(item)) continue;
    sum = (sum ?? 0) + item.sizeBytes;
  }
  return sum;
}

export const useWorktreesStore = defineStore('kimi.worktrees', () => {
  const items = ref<AppWorktree[]>([]);
  const totalSizeBytes = ref<number | undefined>(undefined);
  const loaded = ref(false);
  const refreshingSizes = ref(false);
  const loadError = ref<string | null>(null);
  const removals = ref<WorktreeRemovalItem[]>([]);
  const deletedSessionTitles = ref<Record<string, string>>({});
  const lastRemindedLevel = ref(loadRemindedLevel());
  let listSeq = 0;
  let listInFlight: Promise<boolean> | undefined;
  let pumping = false;
  let sizeBackfillTimer: ReturnType<typeof setTimeout> | undefined;
  let sizeBackfillAttempts = 0;
  let sizeBackfillEnabled = true;
  let sizeBackfillConsumers = 0;

  const groups = computed<WorktreeProjectGroup[]>(() => groupWorktreesByProject(items.value));

  const shouldRemindDiskUsage = computed<boolean>(() =>
    shouldRemindWorktreeDisk(totalSizeBytes.value, lastRemindedLevel.value),
  );

  const sizesPending = computed<boolean>(() => items.value.some(worktreeSizePending));

  const sizesPartial = computed<boolean>(
    () => sizesPending.value || items.value.some((item) => item.sizeStatus === 'failed'),
  );

  function setRemindedLevel(level: number): void {
    if (level === lastRemindedLevel.value) return;
    lastRemindedLevel.value = level;
    safeSetString(STORAGE_KEYS.worktreeDiskRemindedLevel, String(level));
  }

  function setTotalSize(next: number | undefined): void {
    totalSizeBytes.value = next;
    setRemindedLevel(nextWorktreeDiskRemindedLevel(next, lastRemindedLevel.value, false, sizesPartial.value));
  }

  function markDiskUsageReminded(): void {
    setRemindedLevel(
      nextWorktreeDiskRemindedLevel(totalSizeBytes.value, lastRemindedLevel.value, true, sizesPartial.value),
    );
  }

  function cancelSizeBackfill(): void {
    if (sizeBackfillTimer === undefined) return;
    clearTimeout(sizeBackfillTimer);
    sizeBackfillTimer = undefined;
  }

  function scheduleSizeBackfill(continuing: boolean): void {
    cancelSizeBackfill();
    if (!sizeBackfillEnabled) return;
    if (!continuing) sizeBackfillAttempts = 0;
    if (!items.value.some(worktreeSizePending)) return;
    const hasExplicitStatus = items.value.some((item) => item.sizeStatus !== undefined);
    if (!hasExplicitStatus && sizeBackfillAttempts >= WORKTREE_SIZE_BACKFILL_MAX_ATTEMPTS) {
      items.value = items.value.map((item) =>
        item.sizeStatus === undefined && item.sizeBytes === undefined ? { ...item, sizeStatus: 'failed' } : item,
      );
      const knownBytes = knownSizeBytes(items.value);
      if (knownBytes !== undefined) setTotalSize(knownBytes);
      return;
    }
    sizeBackfillTimer = setTimeout(() => {
      sizeBackfillTimer = undefined;
      if (!sizeBackfillEnabled || refreshingSizes.value) return;
      sizeBackfillAttempts += 1;
      void fetchList(false, true);
    }, WORKTREE_SIZE_BACKFILL_DELAY_MS);
  }

  function stopSizeBackfill(): void {
    sizeBackfillEnabled = false;
    cancelSizeBackfill();
  }

  function acquireSizeBackfill(): () => void {
    sizeBackfillConsumers += 1;
    sizeBackfillEnabled = true;
    if (loaded.value && sizesPending.value && sizeBackfillTimer === undefined && listInFlight === undefined) {
      scheduleSizeBackfill(true);
    }
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      sizeBackfillConsumers = Math.max(0, sizeBackfillConsumers - 1);
      if (sizeBackfillConsumers === 0) stopSizeBackfill();
    };
  }

  function fetchList(refreshSizes: boolean, backfill = false): Promise<boolean> {
    const seq = ++listSeq;
    cancelSizeBackfill();
    if (refreshSizes) refreshingSizes.value = true;
    const promise = (async () => {
      try {
        const list = await getClientApi().listWorktrees(refreshSizes ? { refreshSizes: true } : undefined);
        if (seq !== listSeq) return false;
        items.value = list.items;
        setTotalSize(
          list.totalSizeBytes ?? (sizesPending.value ? undefined : knownSizeBytes(list.items)),
        );
        loaded.value = true;
        loadError.value = null;
        scheduleSizeBackfill(backfill);
        return true;
      } catch (error) {
        if (seq === listSeq) {
          loadError.value = errorText(error);
          if (sizesPending.value) {
            const knownBytes = knownSizeBytes(items.value);
            if (knownBytes !== undefined) setTotalSize(knownBytes);
          }
        }
        return false;
      } finally {
        if (seq === listSeq) refreshingSizes.value = false;
      }
    })().finally(() => {
      if (listInFlight === promise) listInFlight = undefined;
    });
    listInFlight = promise;
    return promise;
  }

  function load(): Promise<boolean> {
    if (sizeBackfillConsumers > 0) sizeBackfillEnabled = true;
    return fetchList(false);
  }

  function revalidate(): Promise<boolean> {
    if (sizeBackfillConsumers > 0) sizeBackfillEnabled = true;
    return listInFlight ?? fetchList(false);
  }

  function refreshSizes(): Promise<boolean> {
    if (sizeBackfillConsumers > 0) sizeBackfillEnabled = true;
    return fetchList(true);
  }

  function ensureLoaded(): Promise<boolean> {
    if (listInFlight !== undefined) return revalidate();
    if (loaded.value && !sizesPending.value) return Promise.resolve(true);
    return revalidate();
  }

  async function checkDiskUsageReminder(): Promise<number | null> {
    await ensureLoaded();
    return shouldRemindDiskUsage.value ? (totalSizeBytes.value ?? null) : null;
  }

  async function inspect(paths: readonly string[]): Promise<WorktreeInspection | null> {
    if (paths.length === 0) return { items: [], errors: {} };
    try {
      return await getClientApi().inspectWorktrees([...paths]);
    } catch {
      return null;
    }
  }

  function patchRemoval(path: string, patch: Partial<WorktreeRemovalItem>): void {
    removals.value = removals.value.map((item) => (item.path === path ? { ...item, ...patch } : item));
  }

  function forgetWorktree(path: string): void {
    const removed = items.value.find((item) => item.path === path);
    if (removed === undefined) return;
    items.value = items.value.filter((item) => item.path !== path);
    if (items.value.length === 0) {
      setTotalSize(0);
    } else if (totalSizeBytes.value !== undefined) {
      const removedBytes = hasReadySizeBytes(removed) ? removed.sizeBytes : 0;
      setTotalSize(Math.max(0, totalSizeBytes.value - removedBytes));
    } else if (!sizesPending.value) {
      setTotalSize(knownSizeBytes(items.value));
    }
    if (deletedSessionTitles.value[path] !== undefined) {
      const next = { ...deletedSessionTitles.value };
      delete next[path];
      deletedSessionTitles.value = next;
    }
  }

  async function pump(): Promise<void> {
    if (pumping) return;
    pumping = true;
    let removedAny = false;
    try {
      for (;;) {
        const next = removals.value.find((item) => item.state === 'waiting');
        if (next === undefined) break;
        patchRemoval(next.path, { state: 'deleting', reason: undefined, output: undefined });
        try {
          const result = await getClientApi().removeWorktree({
            path: next.path,
            deleteBranch: next.deleteBranch,
            ...(next.batchCount !== undefined ? { batchCount: next.batchCount } : {}),
          });
          patchRemoval(next.path, { state: 'deleted', branchDeleted: result.branchDeleted });
          forgetWorktree(next.path);
          removedAny = true;
        } catch (error) {
          const failure = worktreeRemoveFailure(error);
          patchRemoval(next.path, {
            state: 'failed',
            reason: failure?.reason ?? 'unknown',
            output: failure?.output ?? errorText(error),
          });
        }
      }
    } finally {
      pumping = false;
    }
    if (removedAny) void fetchList(false);
  }

  function enqueueRemovals(requests: readonly WorktreeRemovalRequest[]): void {
    const next = [...removals.value];
    for (const request of requests) {
      const existingIndex = next.findIndex((item) => item.path === request.path);
      const existing = existingIndex === -1 ? undefined : next[existingIndex];
      if (existing !== undefined && (existing.state === 'waiting' || existing.state === 'deleting')) continue;
      const worktree = items.value.find((item) => item.path === request.path);
      if (worktree !== undefined && isLiveProjectWorktree(worktree)) continue;
      const entry: WorktreeRemovalItem = {
        path: request.path,
        name: worktree?.name ?? existing?.name ?? request.path,
        branch: worktree?.branch ?? existing?.branch,
        deleteBranch: request.deleteBranch === true,
        ...(request.batchCount !== undefined ? { batchCount: request.batchCount } : {}),
        state: 'waiting',
      };
      if (existingIndex === -1) next.push(entry);
      else next[existingIndex] = entry;
    }
    removals.value = next;
    void pump();
  }

  function retryFailedRemovals(paths?: readonly string[]): void {
    const only = paths === undefined ? undefined : new Set(paths);
    const retrying = (item: WorktreeRemovalItem): boolean =>
      item.state === 'failed' && (only === undefined || only.has(item.path));
    const batchCount = removals.value.filter(retrying).length;
    removals.value = removals.value.map((item) =>
      retrying(item) ? { ...item, state: 'waiting', reason: undefined, output: undefined, batchCount } : item,
    );
    void pump();
  }

  function removalFor(path: string): WorktreeRemovalItem | undefined {
    return removals.value.find((item) => item.path === path);
  }

  function dismissRemovals(paths: readonly string[], states: readonly WorktreeRemovalState[] = ['deleted', 'failed']): void {
    const only = new Set(paths);
    const next = removals.value.filter(
      (item) =>
        !only.has(item.path) || item.state === 'waiting' || item.state === 'deleting' || !states.includes(item.state),
    );
    if (next.length !== removals.value.length) removals.value = next;
  }

  function recordSessionRemovalFailure(failure: WorktreeSessionRemovalFailure): void {
    const existing = removals.value.find((item) => item.path === failure.path);
    if (existing !== undefined && (existing.state === 'waiting' || existing.state === 'deleting')) {
      deletedSessionTitles.value = { ...deletedSessionTitles.value, [failure.path]: failure.sessionTitle };
      return;
    }
    const worktree = items.value.find((item) => item.path === failure.path);
    const entry: WorktreeRemovalItem = {
      path: failure.path,
      name: worktree?.name ?? existing?.name ?? failure.path,
      branch: failure.branch ?? worktree?.branch ?? existing?.branch,
      deleteBranch: failure.deleteBranch === true,
      state: 'failed',
      reason: failure.reason ?? 'unknown',
      output: failure.output,
    };
    removals.value = [...removals.value.filter((item) => item.path !== failure.path), entry];
    deletedSessionTitles.value = { ...deletedSessionTitles.value, [failure.path]: failure.sessionTitle };
  }

  function reset(): void {
    listSeq += 1;
    listInFlight = undefined;
    items.value = [];
    totalSizeBytes.value = undefined;
    loaded.value = false;
    refreshingSizes.value = false;
    loadError.value = null;
    removals.value = [];
    deletedSessionTitles.value = {};
    cancelSizeBackfill();
    sizeBackfillAttempts = 0;
    sizeBackfillEnabled = true;
    sizeBackfillConsumers = 0;
    lastRemindedLevel.value = 0;
  }

  return {
    items,
    totalSizeBytes,
    loaded,
    refreshingSizes,
    loadError,
    groups,
    removals,
    deletedSessionTitles,
    lastRemindedLevel,
    shouldRemindDiskUsage,
    sizesPending,
    sizesPartial,
    load,
    revalidate,
    refreshSizes,
    stopSizeBackfill,
    acquireSizeBackfill,
    ensureLoaded,
    inspect,
    enqueueRemovals,
    retryFailedRemovals,
    removalFor,
    dismissRemovals,
    recordSessionRemovalFailure,
    checkDiskUsageReminder,
    markDiskUsageReminded,
    reset,
  };
});

export function worktreesStore() {
  return useWorktreesStore(clientPinia);
}
