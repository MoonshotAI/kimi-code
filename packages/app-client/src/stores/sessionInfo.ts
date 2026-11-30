import { ref } from 'vue';
import { defineStore } from 'pinia';

import type {
  GitStatusEntry,
  ReadRequestOptions,
  SessionContextSummary,
} from '@moonshot-ai/app-core/api';
import type { WorkspaceFolder } from '@moonshot-ai/app-core/client';
import { clientPinia } from './pinia';

const FS_GIT_UNAVAILABLE_CODE = 40908;

export type SessionFolderGitState =
  | { status: 'loading' }
  | { status: 'ready'; value: GitStatusEntry }
  | { status: 'non-git' }
  | { status: 'error' };

export interface SessionFolderInfoRow extends WorkspaceFolder {
  state: SessionFolderGitState;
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
    }));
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
    }
    for (const folder of nextFolders) {
      if (stateBySession.value[sessionId]?.[folder.path] === undefined) {
        setFolderState(sessionId, folder.path, { status: 'loading' });
      }
    }
  }

  function folderState(sessionId: string, path: string): SessionFolderGitState | undefined {
    return stateBySession.value[sessionId]?.[path];
  }

  function setFolderState(sessionId: string, path: string, state: SessionFolderGitState): void {
    stateBySession.value[sessionId] = { ...stateBySession.value[sessionId], [path]: state };
  }

  function setFolderLoadError(sessionId: string, path: string, code?: number): void {
    const current = stateBySession.value[sessionId]?.[path];
    if (code !== FS_GIT_UNAVAILABLE_CODE && current?.status === 'ready') return;
    setFolderState(sessionId, path, { status: code === FS_GIT_UNAVAILABLE_CODE ? 'non-git' : 'error' });
  }

  function nextFolderGeneration(sessionId: string): number {
    const generation = (generationBySession.get(sessionId) ?? 0) + 1;
    generationBySession.set(sessionId, generation);
    return generation;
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
    generationBySession.delete(sessionId);
    contextQueuedRefreshBySession.delete(sessionId);
    contextGenerationBySession.delete(sessionId);
    delete foldersBySession.value[sessionId];
    delete stateBySession.value[sessionId];
    delete contextBySession.value[sessionId];
  }

  return {
    folderInFlightBySession,
    folderQueuedRefreshBySession,
    contextInFlightBySession,
    contextQueuedRefreshBySession,
    rows,
    contextState,
    existingContextValue,
    observedFolders,
    observedFolderSessionIds,
    setObservedFolders,
    folderState,
    setFolderState,
    setFolderLoadError,
    nextFolderGeneration,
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
