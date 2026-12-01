import { ref } from 'vue';
import { defineStore } from 'pinia';

import {
  FS_DIRECTORY_NOT_FOUND_CODE,
  FS_GIT_UNAVAILABLE_CODE,
  type GitStatusEntry,
  type ReadRequestOptions,
  type SessionContextSummary,
} from '@moonshot-ai/app-core/api';
import type { WorkspaceFolder } from '@moonshot-ai/app-core/client';
import { clientPinia } from './pinia';

export type SessionFolderGitState =
  | { status: 'loading' }
  | { status: 'ready'; value: GitStatusEntry }
  | { status: 'non-git' }
  | { status: 'missing' }
  | { status: 'error'; output?: string };

export interface SessionFolderInfoRow extends WorkspaceFolder {
  state: SessionFolderGitState;
  statusLoading?: boolean;
  pullRequestLoading?: boolean;
}

export interface SessionInfoRefreshError {
  output: string;
}

export type SessionContextInfoState =
  | { status: 'loading'; value?: SessionContextSummary }
  | { status: 'ready'; value: SessionContextSummary }
  | { status: 'error'; message: string; value?: SessionContextSummary };

function folderSignature(folders: readonly WorkspaceFolder[]): string {
  return JSON.stringify(folders.map((folder) => [folder.path, folder.primary]));
}

export const useSessionInfoStore = defineStore('kimi.sessionInfo', () => {
  const observedBySession = ref<Record<string, readonly WorkspaceFolder[]>>({});
  const foldersBySession = ref<Record<string, readonly WorkspaceFolder[]>>({});
  const stateBySession = ref<Record<string, Record<string, SessionFolderGitState>>>({});
  const pullRequestLoadingBySession = ref<Record<string, Record<string, boolean>>>({});
  const refreshingBySession = ref<Record<string, boolean>>({});
  const statusLoadingBySession = ref<Record<string, boolean>>({});
  const statusRequestBySession = new Map<string, symbol>();
  const refreshErrorBySession = ref<Record<string, SessionInfoRefreshError>>({});
  const observedContextBySession = ref<Record<string, true>>({});
  const contextBySession = ref<Record<string, SessionContextInfoState>>({});

  const generationBySession = new Map<string, number>();
  const folderInFlightBySession = new Map<string, Promise<void>>();
  const folderQueuedRefreshBySession = new Map<string, Promise<void>>();
  const contextGenerationBySession = new Map<string, number>();
  const contextInFlightBySession = new Map<string, Promise<void>>();
  const contextQueuedRefreshBySession = new Map<string, Promise<void>>();

  function rows(sessionId: string): SessionFolderInfoRow[] {
    const folders = observedBySession.value[sessionId] ?? foldersBySession.value[sessionId];
    if (!folders) return [];
    return folders.map((folder) => ({
      ...folder,
      state: stateBySession.value[sessionId]?.[folder.path] ?? { status: 'loading' },
      statusLoading: statusLoadingBySession.value[sessionId] === true,
      pullRequestLoading: pullRequestLoadingBySession.value[sessionId]?.[folder.path] === true,
    }));
  }

  function refreshing(sessionId: string): boolean {
    return refreshingBySession.value[sessionId] === true;
  }

  function refreshError(sessionId: string): SessionInfoRefreshError | null {
    return refreshErrorBySession.value[sessionId] ?? null;
  }

  function setRefreshing(sessionId: string, value: boolean): void {
    if (value) refreshingBySession.value[sessionId] = true;
    else delete refreshingBySession.value[sessionId];
  }

  function beginStatusRequest(sessionId: string): symbol {
    const request = Symbol('status');
    statusRequestBySession.set(sessionId, request);
    statusLoadingBySession.value[sessionId] = true;
    return request;
  }

  function endStatusRequest(sessionId: string, request: symbol): void {
    if (statusRequestBySession.get(sessionId) !== request) return;
    statusRequestBySession.delete(sessionId);
    delete statusLoadingBySession.value[sessionId];
  }

  function setPullRequestLoading(sessionId: string, paths: readonly string[], loading: boolean): void {
    const next = { ...pullRequestLoadingBySession.value[sessionId] };
    for (const path of paths) {
      if (loading) next[path] = true;
      else delete next[path];
    }
    pullRequestLoadingBySession.value[sessionId] = next;
  }

  function setRefreshError(sessionId: string, output: string | null): void {
    if (output === null) delete refreshErrorBySession.value[sessionId];
    else refreshErrorBySession.value[sessionId] = { output };
  }

  function contextState(sessionId: string): SessionContextInfoState | undefined {
    return contextBySession.value[sessionId];
  }

  function existingContextValue(sessionId: string): SessionContextSummary | undefined {
    return contextBySession.value[sessionId]?.value;
  }

  function observedFolders(sessionId: string): readonly WorkspaceFolder[] | undefined {
    return observedBySession.value[sessionId];
  }

  function observedFolderSessionIds(): string[] {
    return Object.keys(observedBySession.value);
  }

  function setObservedFolders(sessionId: string, folders: readonly WorkspaceFolder[]): void {
    const nextFolders = folders.map((folder) => ({ ...folder }));
    const nextSignature = folderSignature(nextFolders);
    const previousFolders = foldersBySession.value[sessionId];
    observedBySession.value[sessionId] = nextFolders;
    foldersBySession.value[sessionId] = nextFolders;
    if (previousFolders === undefined || folderSignature(previousFolders) !== nextSignature) {
      stateBySession.value[sessionId] = {};
      pullRequestLoadingBySession.value[sessionId] = {};
      setRefreshError(sessionId, null);
    }
    const pendingPullRequests: string[] = [];
    for (const folder of nextFolders) {
      if (stateBySession.value[sessionId]?.[folder.path] === undefined) {
        setFolderState(sessionId, folder.path, { status: 'loading' });
        pendingPullRequests.push(folder.path);
      }
    }
    setPullRequestLoading(sessionId, pendingPullRequests, true);
  }

  function folderState(sessionId: string, path: string): SessionFolderGitState | undefined {
    return stateBySession.value[sessionId]?.[path];
  }

  function setFolderState(sessionId: string, path: string, state: SessionFolderGitState): void {
    stateBySession.value[sessionId] = { ...stateBySession.value[sessionId], [path]: state };
  }

  function setFolderLoadError(sessionId: string, path: string, error: { code?: number; output: string }): boolean {
    if (error.code === FS_GIT_UNAVAILABLE_CODE) {
      setFolderState(sessionId, path, { status: 'non-git' });
      return false;
    }
    if (error.code === FS_DIRECTORY_NOT_FOUND_CODE) {
      setFolderState(sessionId, path, { status: 'missing' });
      return false;
    }
    if (stateBySession.value[sessionId]?.[path]?.status === 'ready') return true;
    setFolderState(sessionId, path, { status: 'error', output: error.output });
    return false;
  }

  function nextFolderGeneration(sessionId: string): number {
    const generation = (generationBySession.get(sessionId) ?? 0) + 1;
    generationBySession.set(sessionId, generation);
    return generation;
  }

  function isFolderGenerationCurrent(sessionId: string, generation: number): boolean {
    return generationBySession.get(sessionId) === generation;
  }

  function isFolderLoadCurrent(sessionId: string, generation: number, path: string, options?: ReadRequestOptions): boolean {
    return generationBySession.get(sessionId) === generation &&
      observedBySession.value[sessionId]?.some((folder) => folder.path === path) === true &&
      options?.signal?.aborted !== true;
  }

  function isObservingContext(sessionId: string): boolean {
    return observedContextBySession.value[sessionId] === true;
  }

  function observedContextSessionIds(): string[] {
    return Object.keys(observedContextBySession.value);
  }

  function markContextObserved(sessionId: string): void {
    observedContextBySession.value[sessionId] = true;
    const previous = existingContextValue(sessionId);
    contextBySession.value[sessionId] = previous !== undefined
      ? { status: 'loading', value: previous }
      : { status: 'loading' };
  }

  function markContextLoading(sessionId: string): void {
    const previous = existingContextValue(sessionId);
    if (previous !== undefined) {
      contextBySession.value[sessionId] = { status: 'loading', value: previous };
    }
  }

  function setContextState(sessionId: string, state: SessionContextInfoState): void {
    contextBySession.value[sessionId] = state;
  }

  function nextContextGeneration(sessionId: string): number {
    const generation = (contextGenerationBySession.get(sessionId) ?? 0) + 1;
    contextGenerationBySession.set(sessionId, generation);
    return generation;
  }

  function isContextLoadCurrent(sessionId: string, generation: number, options?: ReadRequestOptions): boolean {
    return contextGenerationBySession.get(sessionId) === generation &&
      observedContextBySession.value[sessionId] === true &&
      options?.signal?.aborted !== true;
  }

  function unobserve(sessionId: string): void {
    delete observedBySession.value[sessionId];
    nextFolderGeneration(sessionId);
    folderInFlightBySession.delete(sessionId);
    delete refreshingBySession.value[sessionId];
    statusRequestBySession.delete(sessionId);
    delete statusLoadingBySession.value[sessionId];
  }

  function unobserveContext(sessionId: string): void {
    delete observedContextBySession.value[sessionId];
    nextContextGeneration(sessionId);
    contextInFlightBySession.delete(sessionId);
  }

  function $resetSession(sessionId: string): void {
    unobserve(sessionId);
    unobserveContext(sessionId);
    folderQueuedRefreshBySession.delete(sessionId);
    contextQueuedRefreshBySession.delete(sessionId);
    delete foldersBySession.value[sessionId];
    delete stateBySession.value[sessionId];
    delete pullRequestLoadingBySession.value[sessionId];
    delete refreshErrorBySession.value[sessionId];
    delete contextBySession.value[sessionId];
  }

  return {
    folderInFlightBySession,
    folderQueuedRefreshBySession,
    contextInFlightBySession,
    contextQueuedRefreshBySession,
    rows,
    refreshing,
    refreshError,
    setRefreshing,
    beginStatusRequest,
    endStatusRequest,
    setPullRequestLoading,
    setRefreshError,
    contextState,
    existingContextValue,
    observedFolders,
    observedFolderSessionIds,
    setObservedFolders,
    folderState,
    setFolderState,
    setFolderLoadError,
    nextFolderGeneration,
    isFolderGenerationCurrent,
    isFolderLoadCurrent,
    isObservingContext,
    observedContextSessionIds,
    markContextObserved,
    markContextLoading,
    setContextState,
    nextContextGeneration,
    isContextLoadCurrent,
    unobserve,
    unobserveContext,
    $resetSession,
  };
});

export function sessionInfoStore() {
  return useSessionInfoStore(clientPinia);
}
