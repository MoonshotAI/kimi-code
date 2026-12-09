import { watch } from 'vue';
import { isDaemonApiError, type AppSession, type FsEntry, type KimiWebApi, type ReadRequestOptions } from '@moonshot-ai/app-core/api';
import {
  blobToBase64,
  isAbsoluteLocalPath,
  isKimiFileUrl,
  logWarn,
  parseKimiFileId,
  pathRelativeTo,
  workspaceRootKey,
} from '@moonshot-ai/app-core/lib';
import { getClientApi, getDeviceApi } from '../client/api';
import { filesStore, type FileTreeWorkspaceScope } from '../stores/files';
import { sessionsStore } from '../stores/sessions';
import { workspacesStore } from '../stores/workspaces';
import { useWarningActions } from './useWarningActions';
import type { FileSearch } from './useMentionMenu';

const FS_PATH_NOT_FOUND_CODE = 40409;
const IMAGE_READ_MAX_BYTES = 10_485_760;
const SESSION_MEDIA_CACHE_MAX_ENTRIES = 64;
const SESSION_MEDIA_CACHE_MAX_BYTES = 32 * 1024 * 1024;

type SuggestRequest = [input: { query: string; limit: number }, options: { signal?: AbortSignal }];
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
      additional.map((root) => api.suggestFilesAtRoots([root], { ...input, limit: 1 }, options).then(() => [root], () => [])),
    );
    return api.suggestFilesAtRoots([workDir, ...reachable.flat()], ...request);
  }
}

function workspaceMachineApi(workspaceId: string | null | undefined) {
  return getDeviceApi(workspaceId ? workspacesStore().workspaceById.get(workspaceId)?.hostId : undefined);
}

export function useWorkspaceFiles() {
  const store = filesStore();
  const { pushOperationFailure } = useWarningActions();

  async function loadGitStatus(sessionId: string, options?: ReadRequestOptions & { root?: string }): Promise<void> {
    if (options?.signal?.aborted) return;
    const root = options?.root;
    const requestKey = root === undefined ? undefined : `${sessionId}\0${root}`;
    const requestSeq = requestKey === undefined ? 0 : store.nextGitStatusRequestSeq(requestKey);
    try {
      const api = getClientApi();
      const result = await (options === undefined
        ? api.getGitStatus(sessionId)
        : options.root === undefined
          ? api.getGitStatus(sessionId, undefined, options)
          : api.getGitStatus(sessionId, { root: options.root }, options));
      if (options?.signal?.aborted) return;
      if (requestKey !== undefined && !store.isGitStatusRequestCurrent(requestKey, requestSeq)) return;
      if (options?.root !== undefined) {
        store.setSessionRootGitStatus(sessionId, options.root, result);
        return;
      }
      store.setSessionGitStatus(sessionId, result);
      const pr = toSessionPullRequest(result.pullRequest);
      sessionsStore().updateSession(sessionId, (s) =>
        samePullRequest(s.pullRequest, pr) ? s : { ...s, pullRequest: pr },
      );
    } catch {}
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
    const workspace = workspacesStore().visibleWorkspace;
    if (!workspace?.root) return null;
    const absolutePath = isAbsoluteLocalPath(path) ? path : `${workspace.root.replace(/[\\/]+$/, '')}/${path}`;
    return getDeviceApi(workspace.hostId).downloadHostFile(absolutePath, opts);
  }

  async function readHostFileContent(path: string) {
    return workspaceMachineApi(workspacesStore().activeWorkspaceId).readHostFileContent(path);
  }

  async function probeWorkspacePath(path: string, kind: 'file' | 'folder'): Promise<boolean> {
    const sid = sessionsStore().activeSessionId;
    if (!sid) {
      let abs = path;
      if (!isAbsoluteLocalPath(path)) {
        const wid = workspacesStore().activeWorkspaceId;
        const root = wid ? workspacesStore().mergedWorkspaces.find((w) => w.id === wid)?.root : undefined;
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

  const sessionMediaImageCache = new Map<string, string>();
  let sessionMediaCacheBytes = 0;

  function readSessionMediaCache(key: string): string | undefined {
    const hit = sessionMediaImageCache.get(key);
    if (hit === undefined) return undefined;
    sessionMediaImageCache.delete(key);
    sessionMediaImageCache.set(key, hit);
    return hit;
  }

  function writeSessionMediaCache(key: string, dataUrl: string): void {
    const bytes = dataUrl.length * 2;
    if (bytes > SESSION_MEDIA_CACHE_MAX_BYTES) return;
    const existing = sessionMediaImageCache.get(key);
    if (existing !== undefined) {
      sessionMediaCacheBytes -= existing.length * 2;
      sessionMediaImageCache.delete(key);
    }
    while (
      sessionMediaImageCache.size >= SESSION_MEDIA_CACHE_MAX_ENTRIES ||
      sessionMediaCacheBytes + bytes > SESSION_MEDIA_CACHE_MAX_BYTES
    ) {
      const oldestKey = sessionMediaImageCache.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = sessionMediaImageCache.get(oldestKey);
      if (oldest !== undefined) sessionMediaCacheBytes -= oldest.length * 2;
      sessionMediaImageCache.delete(oldestKey);
    }
    sessionMediaImageCache.set(key, dataUrl);
    sessionMediaCacheBytes += bytes;
  }

  async function resolveSessionMediaImage(sessionId: string, fileId: string, fallbackSrc: string): Promise<string> {
    const cacheKey = `${sessionId}\0${fileId}`;
    const cached = readSessionMediaCache(cacheKey);
    if (cached !== undefined) return cached;
    try {
      const blob = await getClientApi().getSessionMediaBlob(sessionId, fileId, {
        maxBytes: IMAGE_READ_MAX_BYTES,
      });
      const mime = blob.type.split(';', 1)[0]?.trim().toLowerCase() ?? '';
      if (!mime.startsWith('image/') || blob.size === 0 || blob.size > IMAGE_READ_MAX_BYTES) {
        return fallbackSrc;
      }
      const content = await blobToBase64(blob);
      const dataUrl = `data:${mime};base64,${content}`;
      writeSessionMediaCache(cacheKey, dataUrl);
      return dataUrl;
    } catch {
      return fallbackSrc;
    }
  }

  async function resolveImageUrl(src: string, options?: { sessionId?: string }): Promise<string> {
    if (/^(https?:|data:|blob:)/i.test(src)) return src;
    const sid = options?.sessionId || sessionsStore().activeSessionId;
    if (!sid) return src;

    if (isKimiFileUrl(src)) {
      const fileId = parseKimiFileId(src);
      if (fileId === null) return src;
      return resolveSessionMediaImage(sid, fileId, src);
    }

    let path = src;
    if (isAbsoluteLocalPath(path)) {
      const cwd = sessionsStore().sessions.find((s) => s.id === sid)?.cwd;
      const relative = cwd ? pathRelativeTo(path, cwd) : null;
      if (relative) {
        path = relative;
      } else {
        try {
          const result = await readHostFileContent(path);
          if (!result.isBinary || result.encoding !== 'base64') return src;
          return `data:${result.mime};base64,${result.content}`;
        } catch {
          return src;
        }
      }
    }

    try {
      const api = getClientApi();
      const result = await api.readFile(sid, {
        path,
        length: IMAGE_READ_MAX_BYTES,
        allowExternalSymlinks: true,
      });
      if (!result.isBinary || result.encoding !== 'base64' || result.truncated) return src;
      return `data:${result.mime};base64,${result.content}`;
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
        ? workspacesStore().activeWorkspaceId
        : workspacesStore().workspaceIdForSession(session);
    if (!(root ?? workspaceId)) return [];
    const roots = root === undefined ? (session === undefined ? [] : rootsUnlessInPrimary(session)) : [root];
    const request: SuggestRequest = [{ query, limit: 20 }, { signal: options?.signal }];
    try {
      const { items } =
        roots.length > 0
          ? await suggestAtRoots(workspaceMachineApi(workspaceId), roots, ...request)
          : await suggestInWorkspace(workspaceId!, ...request);
      return items.map((item) => ({ path: item.path, name: item.name, kind: item.kind, matchPositions: item.matchPositions }));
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
