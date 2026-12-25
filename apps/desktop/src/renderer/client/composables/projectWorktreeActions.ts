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
} from '../../core/api';
import { getClientApi } from '../client/api';
import { createKeyedRefetch } from '../lib/keyedRefetch';
import { projectWorktreesStore, type ProjectWorktreesBusy } from '../stores/projectWorktrees';

type ProjectWorktreesStore = ReturnType<typeof projectWorktreesStore>;
export type ProjectWorktreeActions = ReturnType<typeof createProjectWorktreeActions>;

const actionsByStore = new WeakMap<ProjectWorktreesStore, ProjectWorktreeActions>();

export function projectWorktreeActions(): ProjectWorktreeActions {
  const store = projectWorktreesStore();
  let actions = actionsByStore.get(store);
  if (actions === undefined) {
    actions = createProjectWorktreeActions(store);
    actionsByStore.set(store, actions);
  }
  return actions;
}

function createProjectWorktreeActions(store: ProjectWorktreesStore) {
  const previewThreadIds = new Map<string, string[] | undefined>();

  const inventoryRefetch = createKeyedRefetch<AppProjectWorktreeInventory>(
    (projectId) => getClientApi().getProjectWorktrees(projectId),
    (projectId, inventory) => store.setInventory(projectId, inventory),
  );
  const scriptsRefetch = createKeyedRefetch<AppProjectScriptState[]>(
    (projectId) => getClientApi().getProjectScripts(projectId),
    (projectId, scripts) => store.setScripts(projectId, scripts),
  );
  const previewRefetch = createKeyedRefetch<AppProjectMergePreview>(
    (projectId) => getClientApi().getProjectMergePreview(projectId, previewThreadIds.get(projectId)),
    (projectId, preview) => store.setMergePreview(projectId, preview),
  );
  const freeSpaceRefetch = createKeyedRefetch<AppProjectFreeSpacePlan>(
    (projectId) => getClientApi().getProjectFreeSpacePlan(projectId),
    (projectId, plan) => store.setFreeSpace(projectId, plan),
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
    if (store.inventoryById[projectId] !== undefined) refreshes.push(inventoryRefetch.run(projectId));
    if (store.mergePreviewById[projectId] !== undefined) refreshes.push(previewRefetch.run(projectId));
    if (store.freeSpaceById[projectId] !== undefined) refreshes.push(freeSpaceRefetch.run(projectId));
    void Promise.allSettled(refreshes);
  }

  function refreshScripts(projectId: string): void {
    if (store.scriptsById[projectId] === undefined) return;
    void scriptsRefetch.run(projectId).catch(() => {});
  }

  async function whileBusy<T>(
    projectId: string,
    busy: ProjectWorktreesBusy,
    action: () => Promise<T>,
  ): Promise<T> {
    store.setBusy(projectId, busy);
    try {
      return await action();
    } finally {
      store.setBusy(projectId, undefined);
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
    store.storeScript(projectId, script);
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
    for (const projectId of Object.keys(store.inventoryById)) refreshWorktrees(projectId);
    for (const projectId of Object.keys(store.scriptsById)) refreshScripts(projectId);
  }

  function forgetProject(projectId: string): void {
    for (const refetch of [inventoryRefetch, scriptsRefetch, previewRefetch, freeSpaceRefetch]) {
      refetch.forget(projectId);
    }
    previewThreadIds.delete(projectId);
    store.forgetProject(projectId);
  }

  function reset(): void {
    for (const refetch of [inventoryRefetch, scriptsRefetch, previewRefetch, freeSpaceRefetch]) {
      refetch.forget();
    }
    previewThreadIds.clear();
    store.reset();
  }

  return {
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
}
