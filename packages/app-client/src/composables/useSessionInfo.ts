import {
  isDaemonApiError,
  type ReadRequestOptions,
  type SessionContextSummary,
} from '@moonshot-ai/app-core/api';
import { workspaceFolders, type WorkspaceFolder } from '@moonshot-ai/app-core/client';
import { getClientApi } from '../client/api';
import {
  sessionInfoStore,
  type SessionContextInfoState,
  type SessionFolderInfoRow,
} from '../stores/sessionInfo';
import { sessionsStore } from '../stores/sessions';
import { workspacesStore } from '../stores/workspaces';

type KimiContextSummaryGetter = (
  sessionId: string,
  agentId?: string,
  options?: ReadRequestOptions,
) => Promise<SessionContextSummary>;

function folderSignature(folders: readonly WorkspaceFolder[]): string {
  return JSON.stringify(folders.map((folder) => [folder.path, folder.primary]));
}

export function useSessionInfo() {
  const store = sessionInfoStore();

  function foldersForSession(sessionId: string): WorkspaceFolder[] {
    const session = sessionsStore().sessions.find((item) => item.id === sessionId);
    if (!session) return [];
    const { root, roots } = workspacesStore().sessionPanelRoots(session);
    return workspaceFolders({ root, additionalDirs: roots.slice(1) });
  }

  function rows(sessionId: string): SessionFolderInfoRow[] {
    return store.rows(sessionId);
  }

  function contextState(sessionId: string): SessionContextInfoState | undefined {
    return store.contextState(sessionId);
  }

  function load(sessionId: string, generation: number, options?: ReadRequestOptions): Promise<void> {
    const folders = store.observedFolders(sessionId) ?? [];
    const promise = (async () => {
      if (folders.length === 0) return;
      const api = getClientApi();
      const roots = folders.map(folder => folder.path);
      try {
        const batch = await api.getGitStatusBatch(sessionId, { roots, includePullRequest: false }, options);
        for (const folder of folders) {
          if (!store.isFolderLoadCurrent(sessionId, generation, folder.path, options)) return;
          const value = batch.results[folder.path];
          if (value !== undefined) {
            const previous = store.folderState(sessionId, folder.path);
            store.setFolderState(sessionId, folder.path, {
              status: 'ready',
              value: {
                ...value,
                pullRequest: previous?.status === 'ready' ? previous.value.pullRequest : value.pullRequest,
              },
            });
          } else {
            store.setFolderLoadError(sessionId, folder.path, batch.errors[folder.path]?.code);
          }
        }
        const prRoots = roots.filter(root => batch.results[root] !== undefined);
        if (prRoots.length === 0) return;
        let pullRequests;
        try {
          pullRequests = await api.getPullRequestBatch(sessionId, { roots: prRoots }, options);
        } catch {
          return;
        }
        for (const root of prRoots) {
          const current = store.folderState(sessionId, root);
          if (store.isFolderLoadCurrent(sessionId, generation, root, options) && current?.status === 'ready' && Object.hasOwn(pullRequests.results, root)) {
            store.setFolderState(sessionId, root, {
              status: 'ready',
              value: { ...current.value, pullRequest: pullRequests.results[root] ?? null },
            });
          }
        }
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') return;
        for (const folder of folders) {
          if (!store.isFolderLoadCurrent(sessionId, generation, folder.path, options)) return;
          store.setFolderLoadError(sessionId, folder.path, isDaemonApiError(error) ? error.code : undefined);
        }
      }
    })().finally(() => {
      if (store.folderInFlightBySession.get(sessionId) === promise) store.folderInFlightBySession.delete(sessionId);
    });
    store.folderInFlightBySession.set(sessionId, promise);
    return promise;
  }

  function observe(sessionId: string, folders: readonly WorkspaceFolder[]): Promise<void> {
    if (folders.length === 0) {
      store.unobserve(sessionId);
      return Promise.resolve();
    }
    for (const observedId of store.observedFolderSessionIds()) {
      if (observedId !== sessionId) store.unobserve(observedId);
    }
    const nextSignature = folderSignature(folders);
    const existing = store.observedFolders(sessionId);
    if (existing !== undefined && folderSignature(existing) === nextSignature) {
      return store.folderInFlightBySession.get(sessionId) ?? Promise.resolve();
    }
    store.setObservedFolders(sessionId, folders);
    return load(sessionId, store.nextFolderGeneration(sessionId));
  }

  function unobserve(sessionId: string): void {
    store.unobserve(sessionId);
  }

  function refresh(sessionId: string, options?: ReadRequestOptions): Promise<void> {
    const tasks: Promise<void>[] = [];
    if (store.isObservingContext(sessionId)) {
      tasks.push(refreshContext(sessionId, options));
    }
    if (!store.observedFolders(sessionId)) {
      return tasks.length > 0 ? Promise.all(tasks).then(() => undefined) : Promise.resolve();
    }
    const queued = store.folderQueuedRefreshBySession.get(sessionId);
    if (queued) {
      tasks.push(queued);
      return Promise.all(tasks).then(() => undefined);
    }
    const existing = store.folderInFlightBySession.get(sessionId);
    if (existing) {
      const reloadQueued = async (): Promise<void> => {
        if (store.folderQueuedRefreshBySession.get(sessionId) !== pending) return;
        store.folderQueuedRefreshBySession.delete(sessionId);
        if (!store.observedFolders(sessionId)) return;
        await load(sessionId, store.nextFolderGeneration(sessionId), options);
      };
      const pending = existing.then(reloadQueued, reloadQueued);
      store.folderQueuedRefreshBySession.set(sessionId, pending);
      tasks.push(pending);
      return Promise.all(tasks).then(() => undefined);
    }
    tasks.push(load(sessionId, store.nextFolderGeneration(sessionId), options));
    return Promise.all(tasks).then(() => undefined);
  }

  function loadContext(sessionId: string, generation: number, options?: ReadRequestOptions): Promise<void> {
    const promise = (async () => {
      if (!sessionId) return;
      let getSummary: KimiContextSummaryGetter | undefined;
      try {
        const api = getClientApi() as { getSessionContextSummary?: KimiContextSummaryGetter };
        if (typeof api.getSessionContextSummary === 'function') {
          getSummary = api.getSessionContextSummary.bind(api);
        }
      } catch {
        return;
      }
      if (!getSummary) return;
      try {
        const value = await getSummary(sessionId, undefined, {
          ...options,
          background: options?.background ?? true,
        });
        if (!store.isContextLoadCurrent(sessionId, generation, options)) return;
        store.setContextState(sessionId, { status: 'ready', value });
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') return;
        if (!store.isContextLoadCurrent(sessionId, generation, options)) return;
        store.setContextState(sessionId, {
          status: 'error',
          message: error instanceof Error ? error.message : String(error),
          value: store.existingContextValue(sessionId),
        });
      }
    })().finally(() => {
      if (store.contextInFlightBySession.get(sessionId) === promise) store.contextInFlightBySession.delete(sessionId);
    });
    store.contextInFlightBySession.set(sessionId, promise);
    return promise;
  }

  function observeContext(sessionId: string, options?: ReadRequestOptions): Promise<void> {
    if (!sessionId) return Promise.resolve();
    for (const observedId of store.observedContextSessionIds()) {
      if (observedId !== sessionId) store.unobserveContext(observedId);
    }
    if (store.isObservingContext(sessionId)) {
      return store.contextInFlightBySession.get(sessionId) ?? Promise.resolve();
    }
    store.markContextObserved(sessionId);
    return loadContext(sessionId, store.nextContextGeneration(sessionId), options);
  }

  function unobserveContext(sessionId: string): void {
    store.unobserveContext(sessionId);
  }

  function reloadContext(sessionId: string, options?: ReadRequestOptions): Promise<void> {
    if (!store.isObservingContext(sessionId)) return Promise.resolve();
    store.markContextLoading(sessionId);
    return loadContext(sessionId, store.nextContextGeneration(sessionId), options);
  }

  function refreshContext(sessionId: string, options?: ReadRequestOptions): Promise<void> {
    if (!store.isObservingContext(sessionId)) return Promise.resolve();
    const queued = store.contextQueuedRefreshBySession.get(sessionId);
    if (queued) return queued;
    const existing = store.contextInFlightBySession.get(sessionId);
    if (!existing) return reloadContext(sessionId, options);
    const reloadQueued = async (): Promise<void> => {
      if (store.contextQueuedRefreshBySession.get(sessionId) !== pending) return;
      store.contextQueuedRefreshBySession.delete(sessionId);
      await reloadContext(sessionId, options);
    };
    const pending = existing.then(reloadQueued, reloadQueued);
    store.contextQueuedRefreshBySession.set(sessionId, pending);
    return pending;
  }

  return {
    foldersForSession,
    rows,
    contextState,
    observe,
    unobserve,
    refresh,
    observeContext,
    unobserveContext,
    refreshContext,
  };
}
