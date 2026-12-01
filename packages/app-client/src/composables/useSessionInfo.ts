import {
  isDaemonApiError,
  type GitBatchError,
  type GitStatusEntry,
  type PullRequestBatchResult,
  type ReadRequestOptions,
  type SessionContextSummary,
} from '@moonshot-ai/app-core/api';
import { workspaceFolders, type WorkspaceFolder } from '@moonshot-ai/app-core/client';
import { isWorktreeSession } from '@moonshot-ai/app-core/lib';
import { getClientApi } from '../client/api';
import {
  sessionInfoStore,
  type SessionContextInfoState,
  type SessionFolderInfoRow,
} from '../stores/sessionInfo';
import { sessionsStore } from '../stores/sessions';
import { workspacesStore } from '../stores/workspaces';

export interface SessionDevicePlace {
  readonly deviceId: string;
  readonly path: string;
}

type KimiContextSummaryGetter = (
  sessionId: string,
  agentId?: string,
  options?: ReadRequestOptions,
) => Promise<SessionContextSummary>;

function folderSignature(folders: readonly WorkspaceFolder[]): string {
  return JSON.stringify(folders.map((folder) => [folder.path, folder.primary]));
}

function errorOutput(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

export function useSessionInfo() {
  const store = sessionInfoStore();

  function foldersForSession(sessionId: string): WorkspaceFolder[] {
    const session = sessionsStore().sessions.find((item) => item.id === sessionId);
    if (!session) return [];
    const { root, roots } = workspacesStore().sessionPanelRoots(session);
    return workspaceFolders({ root, additionalDirs: roots.slice(1) });
  }

  function deviceForSession(sessionId: string): SessionDevicePlace | undefined {
    const session = sessionsStore().sessions.find((item) => item.id === sessionId);
    if (!session) return undefined;
    const workspaces = workspacesStore();
    const workspaceId = workspaces.workspaceIdForSession(session);
    const deviceId = session.deviceId ?? workspaces.mergedWorkspaces.find((item) => item.id === workspaceId)?.deviceId;
    return deviceId === undefined ? undefined : { deviceId, path: workspaces.sessionPanelRoots(session).root };
  }

  function rows(sessionId: string): SessionFolderInfoRow[] {
    return store.rows(sessionId);
  }

  function contextState(sessionId: string): SessionContextInfoState | undefined {
    return store.contextState(sessionId);
  }

  function refreshing(sessionId: string): boolean {
    return store.refreshing(sessionId);
  }

  function refreshError(sessionId: string) {
    return store.refreshError(sessionId);
  }

  function syncWorktreeMissing(sessionId: string, folders: readonly WorkspaceFolder[]): void {
    const primary = folders.find((folder) => folder.primary);
    if (primary === undefined) return;
    const session = sessionsStore().sessions.find((item) => item.id === sessionId);
    if (session === undefined || !isWorktreeSession(session) || session.cwd !== primary.path) return;
    const status = store.folderState(sessionId, primary.path)?.status;
    const missing = status === 'missing';
    if (status !== 'missing' && status !== 'ready' && status !== 'non-git') return;
    if ((session.worktree?.missing === true) === missing) return;
    sessionsStore().updateSession(sessionId, (current) =>
      current.worktree === undefined ? current : { ...current, worktree: { ...current.worktree, missing } },
    );
  }

  function applyPullRequests(
    sessionId: string,
    generation: number,
    roots: readonly string[],
    result: PullRequestBatchResult | { failure: string },
    options?: ReadRequestOptions,
  ): void {
    for (const root of roots) {
      const current = store.folderState(sessionId, root);
      if (!store.isFolderLoadCurrent(sessionId, generation, root, options) || current?.status !== 'ready') continue;
      const { pullRequestStatus: _status, pullRequestError: _error, ...rest } = current.value;
      if ('failure' in result) {
        store.setFolderState(sessionId, root, {
          status: 'ready',
          value: { ...rest, pullRequestStatus: 'failed', pullRequestError: result.failure },
        });
        continue;
      }
      const rootError: GitBatchError | undefined = result.errors[root];
      if (rootError !== undefined) {
        store.setFolderState(sessionId, root, {
          status: 'ready',
          value: { ...rest, pullRequestStatus: 'failed', pullRequestError: rootError.msg },
        });
        continue;
      }
      if (!Object.hasOwn(result.results, root)) continue;
      const reported = result.statuses[root];
      const value: GitStatusEntry = { ...rest, pullRequest: result.results[root] ?? null };
      if (reported?.status !== undefined) value.pullRequestStatus = reported.status;
      if (reported?.error !== undefined) value.pullRequestError = reported.error;
      if (reported?.status === 'failed' && value.pullRequest === null) value.pullRequest = current.value.pullRequest;
      store.setFolderState(sessionId, root, { status: 'ready', value });
    }
  }

  function load(sessionId: string, generation: number, options?: ReadRequestOptions): Promise<void> {
    const folders = store.observedFolders(sessionId) ?? [];
    store.setRefreshing(sessionId, true);
    const promise = (async () => {
      if (folders.length === 0) return;
      const api = getClientApi();
      const roots = folders.map(folder => folder.path);
      try {
        const request = store.beginStatusRequest(sessionId);
        const batch = await api
          .getGitStatusBatch(sessionId, { roots, includePullRequest: false, includeUntracked: true }, options)
          .finally(() => store.endStatusRequest(sessionId, request));
        let staleOutput: string | null = null;
        for (const folder of folders) {
          if (!store.isFolderLoadCurrent(sessionId, generation, folder.path, options)) return;
          const value = batch.results[folder.path];
          if (value !== undefined) {
            const previous = store.folderState(sessionId, folder.path);
            const { pullRequestStatus: _status, pullRequestError: _error, ...status } = value;
            const next: GitStatusEntry = previous?.status === 'ready'
              ? { ...status, pullRequest: previous.value.pullRequest }
              : status;
            if (previous?.status === 'ready') {
              if (previous.value.pullRequestStatus !== undefined) next.pullRequestStatus = previous.value.pullRequestStatus;
              if (previous.value.pullRequestError !== undefined) next.pullRequestError = previous.value.pullRequestError;
            }
            store.setFolderState(sessionId, folder.path, { status: 'ready', value: next });
          } else {
            const rootError = batch.errors[folder.path];
            const kept = store.setFolderLoadError(sessionId, folder.path, {
              code: rootError?.code,
              output: rootError?.msg ?? '',
            });
            if (kept) staleOutput = rootError?.msg ?? '';
          }
        }
        store.setRefreshError(sessionId, staleOutput);
        syncWorktreeMissing(sessionId, folders);
        const prRoots = roots.filter(root => batch.results[root] !== undefined);
        store.setPullRequestLoading(sessionId, roots.filter((root) => !prRoots.includes(root)), false);
        if (prRoots.length === 0) return;
        let pullRequests: PullRequestBatchResult | { failure: string };
        try {
          pullRequests = await api.getPullRequestBatch(sessionId, { roots: prRoots }, options);
        } catch (error) {
          if (isAbort(error)) return;
          pullRequests = { failure: errorOutput(error) };
        }
        applyPullRequests(sessionId, generation, prRoots, pullRequests, options);
        if (store.isFolderGenerationCurrent(sessionId, generation)) store.setPullRequestLoading(sessionId, prRoots, false);
      } catch (error) {
        if (isAbort(error)) return;
        const output = errorOutput(error);
        const code = isDaemonApiError(error) ? error.code : undefined;
        let stale = false;
        for (const folder of folders) {
          if (!store.isFolderLoadCurrent(sessionId, generation, folder.path, options)) return;
          if (store.setFolderLoadError(sessionId, folder.path, { code, output })) stale = true;
        }
        store.setRefreshError(sessionId, stale ? output : null);
        store.setPullRequestLoading(sessionId, roots, false);
        syncWorktreeMissing(sessionId, folders);
      }
    })().finally(() => {
      if (store.folderInFlightBySession.get(sessionId) === promise) {
        store.folderInFlightBySession.delete(sessionId);
        store.setRefreshing(sessionId, false);
      }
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
    deviceForSession,
    rows,
    refreshing,
    refreshError,
    contextState,
    observe,
    unobserve,
    refresh,
    observeContext,
    unobserveContext,
    refreshContext,
  };
}
