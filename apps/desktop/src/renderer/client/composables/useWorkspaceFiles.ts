import { watch } from 'vue';
import {
  FS_DIRECTORY_NOT_FOUND_CODE,
  isDaemonApiError,
  isGitMissingError,
  isFileTooLargeError,
  type AppSession,
  type FsEntry,
  type KimiWebApi,
  type ReadRequestOptions,
  type SuggestFilesOptions,
} from '../../core/api';
import type { FileItem } from '../../core/client';
import { createImageObjectUrl, expandWorkspacePathTilde, fileUrlPath, isAbsoluteLocalPath, isHomePathInput, logWarn, pathRelativeTo, releaseImageObjectUrl, workspaceRootKey } from '../../core/lib';
import {
  noteCreatedLocalImageBlobUrl,
  noteRevokedLocalImageBlobUrl,
  registerLocalImageBlobInvalidator,
} from '../../markdown/lib/localImageUrls';
import { getClientApi, getDeviceApi } from '../client/api';
import { filesStore, type FileTreeWorkspaceScope } from '../stores/files';
import { sessionsStore } from '../stores/sessions';
import { workspacesStore } from '../stores/workspaces';
import { useWorkspaceViews } from './useWorkspaceViews';
import { useWarningActions } from './useWarningActions';
import type { FileSearch } from './useMentionMenu';

const FS_PATH_NOT_FOUND_CODE = 40409;
const FS_TOO_LARGE_CODE = 41302;
const IMAGE_READ_MAX_BYTES = 10_485_760;
const IMAGE_STREAM_MAX_BYTES = 50 * 1024 * 1024;
const IMAGE_STREAM_MAX_REFRESH_RETRIES = 2;
const IMAGE_BLOB_CACHE_MAX_ENTRIES = 8;
const IMAGE_BLOB_CACHE_MAX_BYTES = 64 * 1024 * 1024;

export type ImageBlobInvalidationReason = 'refresh' | 'dispose';

export interface InvalidateImageBlobsOptions {
  reason?: ImageBlobInvalidationReason;
}

interface ImageBlobCacheEntry {
  url: string;
  bytes: number;
  sessionId: string;
}

interface ImageBlobInFlightState {
  invalidated?: ImageBlobInvalidationReason;
}

interface ImageBlobInFlightEntry {
  promise: Promise<string | null>;
  sessionId: string;
  token: symbol;
  state: ImageBlobInFlightState;
}

interface DeferredBlobRelease {
  timer: ReturnType<typeof setTimeout>;
  url: string;
  sessionId: string;
  flush: () => void;
}

const imageBlobCache = new Map<string, ImageBlobCacheEntry>();
const imageBlobInFlight = new Map<string, ImageBlobInFlightEntry>();
const deferredBlobReleases = new Set<DeferredBlobRelease>();
const sessionDisposeEpoch = new Map<string, number>();
let imageBlobCacheBytes = 0;
let imageBlobClearEpoch = 0;

function removeCachedImageBlob(key: string, entry: ImageBlobCacheEntry): void {
  imageBlobCache.delete(key);
  imageBlobCacheBytes -= entry.bytes;
  releaseImageObjectUrl(entry.url);
}

function deferImageBlobRelease(url: string, sessionId: string): void {
  let released = false;
  const entry: DeferredBlobRelease = {
    timer: setTimeout(() => {
      entry.flush();
    }, 0),
    url,
    sessionId,
    flush: () => {
      if (released) return;
      released = true;
      clearTimeout(entry.timer);
      deferredBlobReleases.delete(entry);
      releaseImageObjectUrl(url);
    },
  };
  deferredBlobReleases.add(entry);
}

export function invalidateImageBlobUrl(url: string): void {
  if (!url.startsWith('blob:')) return;
  for (const [key, entry] of imageBlobCache) {
    if (entry.url === url) removeCachedImageBlob(key, entry);
  }
  for (const pending of deferredBlobReleases) {
    if (pending.url === url) pending.flush();
  }
}

export function invalidateImageBlobsForSession(sessionId: string, options?: InvalidateImageBlobsOptions): void {
  const reason: ImageBlobInvalidationReason = options?.reason ?? 'dispose';
  if (reason === 'dispose') {
    sessionDisposeEpoch.set(sessionId, (sessionDisposeEpoch.get(sessionId) ?? 0) + 1);
  }
  for (const [key, entry] of imageBlobCache) {
    if (entry.sessionId === sessionId) removeCachedImageBlob(key, entry);
  }
  for (const [key, entry] of imageBlobInFlight) {
    if (entry.sessionId !== sessionId) continue;
    entry.state.invalidated = reason;
    imageBlobInFlight.delete(key);
  }
  for (const pending of deferredBlobReleases) {
    if (pending.sessionId === sessionId) pending.flush();
  }
}

export function clearImageBlobCache(sessionId?: string): void {
  if (sessionId !== undefined) {
    invalidateImageBlobsForSession(sessionId, { reason: 'dispose' });
    return;
  }
  imageBlobClearEpoch += 1;
  sessionDisposeEpoch.clear();
  for (const [key, entry] of imageBlobCache) {
    imageBlobCache.delete(key);
    releaseImageObjectUrl(entry.url);
  }
  imageBlobCacheBytes = 0;
  for (const [key, entry] of imageBlobInFlight) {
    entry.state.invalidated = 'dispose';
    imageBlobInFlight.delete(key);
  }
  for (const pending of deferredBlobReleases) pending.flush();
}

registerLocalImageBlobInvalidator(invalidateImageBlobUrl);

function isImageTooLargeError(err: unknown): boolean {
  return isFileTooLargeError(err) || (isDaemonApiError(err) && err.code === FS_TOO_LARGE_CODE);
}

async function streamImageBlob(sessionId: string, key: string, load: () => Promise<Blob>, attempt = 0): Promise<string | null> {
  if (sessionsStore().activeSessionId !== sessionId) return null;
  const cached = imageBlobCache.get(key);
  if (cached !== undefined) {
    imageBlobCache.delete(key);
    imageBlobCache.set(key, cached);
    return cached.url;
  }
  const pending = imageBlobInFlight.get(key);
  if (pending !== undefined) return pending.promise;
  if (typeof URL.createObjectURL !== 'function') return null;
  const token = Symbol('stream-image-blob');
  const state: ImageBlobInFlightState = {};
  const clearEpoch = imageBlobClearEpoch;
  const disposeEpoch = sessionDisposeEpoch.get(sessionId) ?? 0;
  const task = (async (): Promise<string | null> => {
    try {
      const blob = await load();
      if (imageBlobInFlight.get(key)?.token !== token) {
        if (
          state.invalidated === 'refresh' &&
          attempt < IMAGE_STREAM_MAX_REFRESH_RETRIES &&
          clearEpoch === imageBlobClearEpoch &&
          (sessionDisposeEpoch.get(sessionId) ?? 0) === disposeEpoch &&
          sessionsStore().activeSessionId === sessionId
        ) {
          return await streamImageBlob(sessionId, key, load, attempt + 1);
        }
        return null;
      }
      if (sessionsStore().activeSessionId !== sessionId) return null;
      const bytes = Number.isFinite(blob.size) ? blob.size : 0;
      if (bytes > IMAGE_STREAM_MAX_BYTES) return null;
      const existing = imageBlobCache.get(key);
      if (existing) return existing.url;
      let url = '';
      url = createImageObjectUrl(blob, () => noteRevokedLocalImageBlobUrl(url));
      noteCreatedLocalImageBlobUrl(url);
      imageBlobCache.set(key, { url, bytes, sessionId });
      imageBlobCacheBytes += bytes;
      while (imageBlobCache.size > IMAGE_BLOB_CACHE_MAX_ENTRIES || (imageBlobCacheBytes > IMAGE_BLOB_CACHE_MAX_BYTES && imageBlobCache.size > 1)) {
        const oldest = imageBlobCache.entries().next().value;
        if (oldest === undefined) break;
        imageBlobCache.delete(oldest[0]);
        imageBlobCacheBytes -= oldest[1].bytes;
        deferImageBlobRelease(oldest[1].url, oldest[1].sessionId);
      }
      return url;
    } catch {
      return null;
    }
  })();
  imageBlobInFlight.set(key, { promise: task, sessionId, token, state });
  void task.finally(() => {
    if (imageBlobInFlight.get(key)?.token === token) imageBlobInFlight.delete(key);
  });
  return task;
}

type SuggestRequest = [input: { query: string; limit: number }, options: SuggestFilesOptions];
type SuggestResult = Awaited<ReturnType<KimiWebApi['suggestFiles']>>;

function toSessionPullRequest(
  pr: { number: number; state: string; url: string } | null,
): AppSession['pullRequest'] {
  if (!pr) return null;
  if (pr.state !== 'open' && pr.state !== 'closed' && pr.state !== 'merged') return null;
  return { number: pr.number, state: pr.state, url: pr.url };
}

function samePullRequest(a: AppSession['pullRequest'], b: AppSession['pullRequest']): boolean {
  const aMissing = a === null || a === undefined;
  const bMissing = b === null || b === undefined;
  if (aMissing || bMissing) return aMissing && bMissing;
  return a.number === b.number && a.state === b.state && a.url === b.url;
}

let suggestUnavailable = false;

async function suggestInWorkspace(workspaceId: string, ...request: SuggestRequest): Promise<SuggestResult> {
  const api = getClientApi();
  if (!suggestUnavailable) {
    try {
      return await api.suggestFiles(workspaceId, ...request);
    } catch (err) {
      if (!isDaemonApiError(err) || err.code !== 404) throw err;
      suggestUnavailable = true;
    }
  }
  return api.searchFiles(workspaceId, ...request);
}

async function suggestAtRoots(
  api: KimiWebApi,
  roots: readonly string[],
  ...request: SuggestRequest
): Promise<SuggestResult> {
  try {
    return await api.suggestFilesAtRoots(roots, ...request);
  } catch (err) {
    if (roots.length === 1 || !isDaemonApiError(err)) throw err;
    const [workDir, ...additional] = roots as [string, ...string[]];
    const [input, options] = request;
    const reachable = await Promise.all(
      additional.map((root) =>
        api.suggestFilesAtRoots([root], { ...input, limit: 1 }, { signal: options.signal }).then(() => [root], () => []),
      ),
    );
    return api.suggestFilesAtRoots([workDir, ...reachable.flat()], ...request);
  }
}

function workspaceMachineApi(workspaceId: string | null | undefined) {
  const { workspaceById } = useWorkspaceViews();
  return getDeviceApi(workspaceId ? workspaceById.value.get(workspaceId)?.hostId : undefined);
}

export function useWorkspaceFiles() {
  const store = filesStore();
  const { pushOperationFailure } = useWarningActions();
  const { activeWorkspaceId, visibleWorkspace, mergedWorkspaces } = useWorkspaceViews();

  async function loadAgentGitStatus(
    sessionId: string,
    agentId: string,
    options: ReadRequestOptions & { root?: string },
  ): Promise<void> {
    const requestKey = `${sessionId}\0agent:${agentId}`;
    const requestSeq = store.nextGitStatusRequestSeq(requestKey);
    store.setAgentGitStatusLoading(sessionId, agentId, true);
    try {
      const result = await getClientApi().getGitStatus(sessionId, { root: options.root, agentId }, options);
      if (store.isGitStatusRequestCurrent(requestKey, requestSeq)) {
        store.setAgentGitStatus(sessionId, agentId, result);
      }
    } catch (error) {
      logWarn('[loadGitStatus] status unavailable for thread', agentId, error);
    } finally {
      if (store.isGitStatusRequestCurrent(requestKey, requestSeq)) {
        store.setAgentGitStatusLoading(sessionId, agentId, false);
      }
    }
  }

  async function loadGitStatus(sessionId: string, options?: ReadRequestOptions & { root?: string; agentId?: string }): Promise<void> {
    if (options?.signal?.aborted) return;
    if (options?.agentId !== undefined) return loadAgentGitStatus(sessionId, options.agentId, options);
    const root = options?.root;
    const requestKey = root === undefined ? sessionId : `${sessionId}\0${root}`;
    const requestSeq = store.nextGitStatusRequestSeq(requestKey);
    const isCurrent = () => !options?.signal?.aborted && store.isGitStatusRequestCurrent(requestKey, requestSeq);
    const checkout = root === undefined ? sessionsStore().sessions.find((s) => s.id === sessionId)?.worktree : undefined;

    function updateAvailability(missing: boolean, branchMissing = false): void {
      if (checkout?.setup.status !== 'ready' || !checkout.path || !isCurrent()) return;
      sessionsStore().updateSession(sessionId, (session) => {
        const worktree = session.worktree;
        if (worktree?.setup !== checkout.setup || worktree.path !== checkout.path) return session;
        if (!!worktree.missing === missing && !!worktree.branchMissing === branchMissing) return session;
        return { ...session, worktree: { ...worktree, missing, branchMissing } };
      });
    }

    try {
      const api = getClientApi();
      const result = await (options === undefined
        ? api.getGitStatus(sessionId)
        : options.root === undefined
          ? api.getGitStatus(sessionId, undefined, options)
          : api.getGitStatus(sessionId, { root: options.root }, options));
      if (!isCurrent()) return;
      if (options?.root !== undefined) {
        store.setSessionRootGitStatus(sessionId, options.root, result);
        return;
      }
      store.setSessionGitStatus(sessionId, result);
      if (checkout?.missing || checkout?.branchMissing) updateAvailability(false);
      const pr = toSessionPullRequest(result.pullRequest);
      sessionsStore().updateSession(sessionId, (s) =>
        samePullRequest(s.pullRequest, pr) ? s : { ...s, pullRequest: pr },
      );
    } catch (error) {
      if (isCurrent()) store.setGitStatusProblem(requestKey, isGitMissingError(error) ? 'unavailable' : 'failed');
      if (!isDaemonApiError(error) || error.code !== FS_DIRECTORY_NOT_FOUND_CODE || !isCurrent()) return;
      if (checkout?.setup.status !== 'ready' || !checkout.path) return;
      const fresh = await getClientApi().getSession(sessionId, options).catch(() => undefined);
      if (fresh?.id !== sessionId || fresh.worktree?.setup.status !== 'ready' || fresh.worktree.path !== checkout.path) return;
      updateAvailability(fresh.worktree.missing === true, fresh.worktree.branchMissing);
    }
  }

  async function loadFileTreeChildren(sessionId: string, path: string, workspace?: FileTreeWorkspaceScope): Promise<void> {
    if (store.isFileTreeLoading(sessionId, path)) return;
    const key = `${sessionId}:${path}`;
    const seq = store.nextFileTreeSeq(key);
    store.beginFileTreeLoad(sessionId, path);
    try {
      const api = getClientApi();
      let items: FsEntry[];
      if (workspace === undefined) {
        const result = await api.listDirectory(sessionId, {
          path,
          showHidden: true,
          allowIgnoredGlobs: ['.tmp', '.tmp/**'],
          allowExternalSymlinks: true,
        });
        items = result.items;
      } else {
        const result = await api.listWorkspaceDirectory(workspace.workspaceId ?? workspace.root, {
          path,
          showHidden: true,
          allowIgnoredGlobs: ['.tmp', '.tmp/**'],
          allowExternalSymlinks: true,
        });
        items = result.items;
      }
      store.commitFileTreeChildren(sessionId, key, seq, path, items);
    } catch (err) {
      if (store.isFileTreeSeqCurrent(sessionId, key, seq)) {
        logWarn('[kimi-code] loadFileTreeChildren failed for', path, err);
        store.failFileTreeLoad(sessionId, path);
      }
    } finally {
      store.endFileTreeLoad(sessionId, key, seq, path);
    }
  }

  async function toggleFileTreeDir(sessionId: string, path: string, workspace?: FileTreeWorkspaceScope): Promise<void> {
    if (store.isFileTreeExpanded(sessionId, path)) {
      store.setFileTreeExpanded(sessionId, path, false);
      return;
    }
    store.setFileTreeExpanded(sessionId, path, true);
    if (!store.hasFileTreeChildren(sessionId, path)) {
      await loadFileTreeChildren(sessionId, path, workspace);
    }
  }

  async function refreshFileTree(sessionId: string, workspace?: FileTreeWorkspaceScope): Promise<void> {
    const paths = store.pruneFileTreeForRefresh(sessionId);
    await Promise.all(paths.map((path) => loadFileTreeChildren(sessionId, path, workspace)));
  }

  function observeSessionMoves(): () => void {
    function onSessionMoved(sid: string): void {
      invalidateImageBlobsForSession(sid, { reason: 'refresh' });
      if (sessionsStore().activeSessionId !== sid) {
        store.clearSessionFileTree(sid);
        store.clearSessionGitStatus(sid);
        return;
      }
      void loadGitStatus(sid);
      if (!store.invalidateSessionFileTree(sid)) return;
      void refreshFileTree(sid);
    }

    return watch(
      () => new Map(sessionsStore().sessions.map((s) => [s.id, s.cwd] as const)),
      (next, previous) => {
        for (const [sid, cwd] of next) {
          if ((previous.get(sid) ?? cwd) !== cwd) onSessionMoved(sid);
        }
      },
    );
  }

  async function readWorkspaceFileBlob(path: string, opts?: { prefixBytes?: number }): Promise<Blob | null> {
    const sid = sessionsStore().activeSessionId;
    if (sid) {
      return getClientApi().downloadSessionFile(sid, path, {
        prefixBytes: opts?.prefixBytes,
        allowExternalSymlinks: true,
      });
    }
    const workspace = visibleWorkspace.value;
    if (!workspace?.root) return null;
    const absolutePath = isAbsoluteLocalPath(path) ? path : `${workspace.root.replace(/[\\/]+$/, '')}/${path}`;
    return getDeviceApi(workspace.hostId).downloadHostFile(absolutePath, opts);
  }

  async function readHostFileContent(path: string) {
    return workspaceMachineApi(activeWorkspaceId.value).readHostFileContent(path);
  }

  async function probeWorkspacePath(path: string, kind: 'file' | 'folder'): Promise<boolean> {
    const sid = sessionsStore().activeSessionId;
    if (!sid) {
      let abs = path;
      if (!isAbsoluteLocalPath(path)) {
        const wid = activeWorkspaceId.value;
        const root = wid ? mergedWorkspaces.value.find((w) => w.id === wid)?.root : undefined;
        if (!root) return true;
        abs = `${root.replace(/[\\/]+$/, '')}/${path}`;
      }
      try {
        await readHostFileContent(abs);
        return true;
      } catch (err) {
        return !(isDaemonApiError(err) && err.code === FS_PATH_NOT_FOUND_CODE);
      }
    }
    try {
      if (isAbsoluteLocalPath(path)) {
        await readHostFileContent(path);
        return true;
      }
      const api = getClientApi();
      if (kind === 'folder') {
        await api.listDirectory(sid, { path, allowExternalSymlinks: true });
      } else {
        await api.readFile(sid, { path, length: 1, allowExternalSymlinks: true });
      }
      return true;
    } catch (err) {
      return !(isDaemonApiError(err) && err.code === FS_PATH_NOT_FOUND_CODE);
    }
  }

  function getFileDownloadUrl(path: string): string | null {
    const sid = sessionsStore().activeSessionId;
    if (!sid) return null;
    return getClientApi().getFileDownloadUrl(sid, path, { allowExternalSymlinks: true });
  }

  async function openWorkspaceFile(path: string, line?: number): Promise<boolean> {
    const sid = sessionsStore().activeSessionId;
    if (!sid) return false;
    try {
      await getClientApi().openFile(sid, { path, line });
      return true;
    } catch (err) {
      pushOperationFailure('openFile', err, { sessionId: sid });
      return false;
    }
  }

  async function revealWorkspaceFile(path: string): Promise<boolean> {
    const sid = sessionsStore().activeSessionId;
    if (!sid) return false;
    try {
      await getClientApi().revealFile(sid, { path });
      return true;
    } catch (err) {
      pushOperationFailure('revealFile', err, { sessionId: sid });
      return false;
    }
  }

  function sessionHostId(session: AppSession | undefined): string | undefined {
    if (session?.hostId !== undefined) return session.hostId;
    const wsId = session === undefined ? activeWorkspaceId.value : workspacesStore().workspaceIdForSession(session);
    return wsId ? mergedWorkspaces.value.find((w) => w.id === wsId)?.hostId : undefined;
  }

  async function resolveLocalImage(candidate: string): Promise<string | null> {
    const sid = sessionsStore().activeSessionId;
    if (!sid) return null;
    const session = sessionsStore().sessions.find((s) => s.id === sid);
    const hostId = sessionHostId(session);
    const deviceApi = getDeviceApi(hostId);
    let path = /^file:/i.test(candidate) ? fileUrlPath(candidate) : candidate;
    if (path === null) return null;
    if (isHomePathInput(path)) {
      const { home } = await deviceApi.getFsHome();
      if (!home || sessionsStore().activeSessionId !== sid) return null;
      path = expandWorkspacePathTilde(path, home);
    }

    const relative = isAbsoluteLocalPath(path) && session?.cwd ? pathRelativeTo(path, session.cwd) : null;
    if (isAbsoluteLocalPath(path) && relative === null) {
      try {
        const result = await deviceApi.readHostFileContent(path);
        if (!result.isBinary || result.encoding !== 'base64') return null;
        return `data:${result.mime};base64,${result.content}`;
      } catch (err) {
        if (!isImageTooLargeError(err)) return null;
      }
      if (sessionsStore().activeSessionId !== sid) return null;
      return streamImageBlob(
        sid,
        `${sid}\0host:${hostId ?? ''}\0${path}`,
        () => deviceApi.downloadHostFile(path, { maxBytes: IMAGE_STREAM_MAX_BYTES }),
      );
    }

    const sessionPath = relative ?? path;
    const api = getClientApi();
    try {
      const result = await api.readFile(sid, {
        path: sessionPath,
        length: IMAGE_READ_MAX_BYTES,
        allowExternalSymlinks: true,
      });
      if (!result.isBinary || result.encoding !== 'base64') return null;
      if (!result.truncated) return `data:${result.mime};base64,${result.content}`;
    } catch (err) {
      if (!isImageTooLargeError(err)) return null;
    }
    if (sessionsStore().activeSessionId !== sid) return null;
    return streamImageBlob(sid, `${sid}\0session:${sessionPath}`, () =>
      api.downloadSessionFile(sid, sessionPath, { allowExternalSymlinks: true, maxBytes: IMAGE_STREAM_MAX_BYTES }),
    );
  }

  async function resolveImageUrl(src: string): Promise<string> {
    if (/^(https?:|data:|blob:)/i.test(src)) return src;
    try {
      return (await resolveLocalImage(src)) ?? src;
    } catch {
      return src;
    }
  }

  function rootsUnlessInPrimary(session: AppSession): readonly string[] {
    const { root, roots } = workspacesStore().sessionPanelRoots(session);
    const workspaceId = workspacesStore().workspaceIdForSession(session);
    const project = workspacesStore().workspaces.find((w) => w.id === workspaceId);
    return project !== undefined && workspaceRootKey(project.root) === workspaceRootKey(root) ? [] : roots;
  }

  const searchFiles: FileSearch = async (query, options) => {
    const session = sessionsStore().sessions.find((s) => s.id === sessionsStore().activeSessionId);
    const root = options?.root;
    const workspaceId =
      session === undefined
        ? activeWorkspaceId.value
        : workspacesStore().workspaceIdForSession(session);
    if (!(root ?? workspaceId)) return [];
    const roots = root === undefined ? (session === undefined ? [] : rootsUnlessInPrimary(session)) : [root];
    const toFileItems = (result: SuggestResult): FileItem[] =>
      result.items.map((item) => ({ path: item.path, name: item.name, kind: item.kind, matchPositions: item.matchPositions }));
    const onPreview = options?.onPreview;
    const request: SuggestRequest = [
      { query, limit: 20 },
      {
        signal: options?.signal,
        onPreview: onPreview === undefined ? undefined : (result) => onPreview(toFileItems(result)),
      },
    ];
    try {
      const result =
        roots.length > 0
          ? await suggestAtRoots(workspaceMachineApi(workspaceId), roots, ...request)
          : await suggestInWorkspace(workspaceId!, ...request);
      return toFileItems(result);
    } catch {
      return [];
    }
  };

  function resetFilesSearch(): void {
    suggestUnavailable = false;
  }

  return {
    loadGitStatus,
    loadFileTreeChildren,
    toggleFileTreeDir,
    refreshFileTree,
    observeSessionMoves,
    readWorkspaceFileBlob,
    readHostFileContent,
    probeWorkspacePath,
    getFileDownloadUrl,
    openWorkspaceFile,
    revealWorkspaceFile,
    resolveImageUrl,
    searchFiles,
    resetFilesSearch,
  };
}
