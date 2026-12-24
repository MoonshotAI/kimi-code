import { ref } from 'vue';
import { defineStore } from 'pinia';
import type {
  AppEvent,
  AppProjectFreeSpacePlan,
  AppProjectMergePreview,
  AppProjectMergeResult,
  AppProjectRepoInfo,
  AppProjectScriptKind,
  AppProjectScriptState,
  AppProjectWorktree,
  AppProjectWorktreeForgetResult,
  AppProjectWorktreeInventory,
  AppProjectWorktreeRemoval,
  AppWorktreeLossCheck,
  RemoveProjectWorktreesInput,
} from '@moonshot-ai/app-core/api';
import { getClientApi } from '../client/api';
import { createKeyedRefetch } from '../lib/keyedRefetch';
import { clientPinia } from './pinia';

export type ProjectWorktreesBusy = 'merging' | 'removing';

export const useProjectWorktreesStore = defineStore('kimi.projectWorktrees', () => {
  const inventoryById = ref<Record<string, AppProjectWorktreeInventory>>({});
  const scriptsById = ref<Record<string, AppProjectScriptState[]>>({});
  const mergePreviewById = ref<Record<string, AppProjectMergePreview>>({});
  const freeSpaceById = ref<Record<string, AppProjectFreeSpacePlan>>({});
  const busyById = ref<Record<string, ProjectWorktreesBusy | undefined>>({});
  const previewThreadIds = new Map<string, string[] | undefined>();

  const inventoryRefetch = createKeyedRefetch<AppProjectWorktreeInventory>(
    (projectId) => getClientApi().getProjectWorktrees(projectId),
    (projectId, inventory) => {
      inventoryById.value = { ...inventoryById.value, [projectId]: inventory };
    },
  );
  const scriptsRefetch = createKeyedRefetch<AppProjectScriptState[]>(
    (projectId) => getClientApi().getProjectScripts(projectId),
    (projectId, scripts) => {
      scriptsById.value = { ...scriptsById.value, [projectId]: scripts };
    },
  );
  const previewRefetch = createKeyedRefetch<AppProjectMergePreview>(
    (projectId) => getClientApi().getProjectMergePreview(projectId, previewThreadIds.get(projectId)),
    (projectId, preview) => {
      mergePreviewById.value = { ...mergePreviewById.value, [projectId]: preview };
    },
  );
  const freeSpaceRefetch = createKeyedRefetch<AppProjectFreeSpacePlan>(
    (projectId) => getClientApi().getProjectFreeSpacePlan(projectId),
    (projectId, plan) => {
      freeSpaceById.value = { ...freeSpaceById.value, [projectId]: plan };
    },
  );

  function load(projectId: string): Promise<AppProjectWorktreeInventory> {
    return inventoryRefetch.run(projectId);
  }

  function loadScripts(projectId: string): Promise<AppProjectScriptState[]> {
    return scriptsRefetch.run(projectId);
  }

  function loadMergePreview(projectId: string, threadIds?: string[]): Promise<AppProjectMergePreview> {
    previewThreadIds.set(projectId, threadIds);
    return previewRefetch.run(projectId);
  }

  function loadFreeSpace(projectId: string): Promise<AppProjectFreeSpacePlan> {
    return freeSpaceRefetch.run(projectId);
  }

  function refreshWorktrees(projectId: string): void {
    const refreshes: Promise<unknown>[] = [];
    if (inventoryById.value[projectId] !== undefined) refreshes.push(inventoryRefetch.run(projectId));
    if (mergePreviewById.value[projectId] !== undefined) refreshes.push(previewRefetch.run(projectId));
    if (freeSpaceById.value[projectId] !== undefined) refreshes.push(freeSpaceRefetch.run(projectId));
    void Promise.allSettled(refreshes);
  }

  function refreshScripts(projectId: string): void {
    if (scriptsById.value[projectId] === undefined) return;
    void scriptsRefetch.run(projectId).catch(() => {});
  }

  async function whileBusy<T>(
    projectId: string,
    busy: ProjectWorktreesBusy,
    action: () => Promise<T>,
  ): Promise<T> {
    busyById.value = { ...busyById.value, [projectId]: busy };
    try {
      return await action();
    } finally {
      busyById.value = { ...busyById.value, [projectId]: undefined };
      refreshWorktrees(projectId);
    }
  }

  function inspect(projectId: string, worktreeIds: string[]): Promise<AppWorktreeLossCheck[]> {
    return getClientApi().inspectProjectWorktrees(projectId, worktreeIds);
  }

  function remove(
    projectId: string,
    input: RemoveProjectWorktreesInput,
  ): Promise<AppProjectWorktreeRemoval[]> {
    return whileBusy(projectId, 'removing', () =>
      getClientApi().removeProjectWorktrees(projectId, input),
    );
  }

  function forget(
    projectId: string,
    worktreeIds: string[],
  ): Promise<AppProjectWorktreeForgetResult[]> {
    return whileBusy(projectId, 'removing', () =>
      getClientApi().forgetProjectWorktrees(projectId, worktreeIds),
    );
  }

  function merge(projectId: string, threadIds: string[]): Promise<AppProjectMergeResult[]> {
    return whileBusy(projectId, 'merging', () =>
      getClientApi().mergeProjectThreads(projectId, threadIds),
    );
  }

  async function leaveOnBranch(projectId: string, worktreeIds: string[]): Promise<AppProjectWorktree[]> {
    const items = await getClientApi().leaveProjectWorktreesOnBranch(projectId, worktreeIds);
    refreshWorktrees(projectId);
    return items;
  }

  async function initRepo(projectId: string): Promise<AppProjectRepoInfo> {
    const repo = await getClientApi().initProjectRepo(projectId);
    refreshWorktrees(projectId);
    return repo;
  }

  function storeScript(projectId: string, script: AppProjectScriptState): AppProjectScriptState {
    scriptsRefetch.outdate(projectId);
    const scripts = scriptsById.value[projectId];
    if (scripts !== undefined) {
      scriptsById.value = {
        ...scriptsById.value,
        [projectId]: scripts.map((item) => (item.kind === script.kind ? script : item)),
      };
    }
    return script;
  }

  async function saveScript(
    projectId: string,
    kind: AppProjectScriptKind,
    content: string,
  ): Promise<AppProjectScriptState> {
    return storeScript(projectId, await getClientApi().putProjectScript(projectId, kind, content));
  }

  async function approveScript(
    projectId: string,
    kind: AppProjectScriptKind,
    sha256: string,
  ): Promise<AppProjectScriptState> {
    try {
      return storeScript(projectId, await getClientApi().approveProjectScript(projectId, kind, sha256));
    } catch (error) {
      refreshScripts(projectId);
      throw error;
    }
  }

  function applyProjectUpdated(event: Extract<AppEvent, { type: 'projectUpdated' }>): void {
    if (event.areas.includes('deleted')) {
      forgetProject(event.projectId);
      return;
    }
    if (event.areas.includes('worktrees')) refreshWorktrees(event.projectId);
    if (event.areas.includes('scripts')) refreshScripts(event.projectId);
  }

  function refreshLoaded(): void {
    for (const projectId of Object.keys(inventoryById.value)) refreshWorktrees(projectId);
    for (const projectId of Object.keys(scriptsById.value)) refreshScripts(projectId);
  }

  function forgetProject(projectId: string): void {
    for (const refetch of [inventoryRefetch, scriptsRefetch, previewRefetch, freeSpaceRefetch]) {
      refetch.forget(projectId);
    }
    previewThreadIds.delete(projectId);
    for (const record of [inventoryById, scriptsById, mergePreviewById, freeSpaceById, busyById]) {
      if (!(projectId in record.value)) continue;
      const next = { ...record.value };
      delete next[projectId];
      record.value = next;
    }
  }

  function reset(): void {
    for (const refetch of [inventoryRefetch, scriptsRefetch, previewRefetch, freeSpaceRefetch]) {
      refetch.forget();
    }
    previewThreadIds.clear();
    inventoryById.value = {};
    scriptsById.value = {};
    mergePreviewById.value = {};
    freeSpaceById.value = {};
    busyById.value = {};
  }

  return {
    inventoryById,
    scriptsById,
    mergePreviewById,
    freeSpaceById,
    busyById,
    load,
    inspect,
    remove,
    forget,
    leaveOnBranch,
    initRepo,
    loadMergePreview,
    merge,
    loadFreeSpace,
    loadScripts,
    saveScript,
    approveScript,
    applyProjectUpdated,
    refreshLoaded,
    forgetProject,
    reset,
  };
});

export function projectWorktreesStore() {
  return useProjectWorktreesStore(clientPinia);
}
