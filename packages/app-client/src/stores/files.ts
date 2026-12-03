import { getClientApi } from '../client/api';
import { ref } from 'vue';
import { defineStore } from 'pinia';
import { isDaemonApiError } from '@moonshot-ai/app-core/api';
import type { FsEntry } from '@moonshot-ai/app-core/api';
import { logWarn, resolveLocalPath } from '@moonshot-ai/app-core/lib';
import { parseDiff, type DiffViewLine } from '@moonshot-ai/app-core/client';
import { buildFullDiffTexts, type DiffFullTexts } from '@moonshot-ai/app-core/client';
import type { FilePreviewRequest } from '@moonshot-ai/app-core/client';
import type { GitStatusEntry } from '../client/types';
import { track } from '../contracts';
import { sessionsStore } from './sessions';
import { clientPinia } from './pinia';

const FS_PATH_NOT_FOUND_CODE = 40409;
const FS_TOO_LARGE_CODE = 41302;
const WORKSPACE_READ_MAX_BYTES = 10_485_760;

export interface FileTreeWorkspaceScope {
  workspaceId?: string;
  root: string;
}

export interface FileTreeSessionState {
  children: Record<string, FsEntry[]>;
  loading: Record<string, boolean>;
  expanded: Record<string, boolean>;
  failed: Record<string, boolean>;
}

function emptyFileTreeSessionState(): FileTreeSessionState {
  return {
    children: Object.create(null) as Record<string, FsEntry[]>,
    loading: Object.create(null) as Record<string, boolean>,
    expanded: Object.create(null) as Record<string, boolean>,
    failed: Object.create(null) as Record<string, boolean>,
  };
}

export const useFilesStore = defineStore('kimi.files', () => {
  const selectedDiffPath = ref<string | null>(null);
  const fileDiffLines = ref<DiffViewLine[]>([]);
  const fileDiffLoading = ref(false);
  const fileDiffTexts = ref<DiffFullTexts | null>(null);
  const fileDiffEmptyFile = ref(false);
  const fileDiffLoadedSeq = ref(0);
  const fileDiffLoadedKey = ref<string | null>(null);
  const fileDiffLoadStartedSeq = ref(0);
  const fileDiffRefreshing = ref(false);
  let fileDiffRequestSeq = 0;
  const selectedDiffRoot = ref<string | undefined>();

  const gitStatusBySession = ref<Record<string, GitStatusEntry>>({});
  const gitStatusBySessionRoot = ref<Record<string, Record<string, GitStatusEntry>>>({});
  const gitStatusRequestSeqBySessionRoot = new Map<string, number>();

  async function readFileContent(path: string): Promise<{
    path: string;
    content: string;
    encoding: 'utf-8' | 'base64';
    mime: string;
    languageId?: string;
    isBinary: boolean;
    size: number;
    lineCount?: number;
    truncated: boolean;
  } | null> {
    const sid = sessionsStore().activeSessionId;
    if (!sid) return null;
    try {
      const api = getClientApi();
      const result = await api.readFile(sid, {
        path,
        length: WORKSPACE_READ_MAX_BYTES,
        allowExternalSymlinks: true,
      });
      return {
        path: result.path,
        content: result.content,
        encoding: result.encoding,
        mime: result.mime,
        languageId: result.languageId,
        isBinary: result.isBinary,
        size: result.size,
        lineCount: result.lineCount,
        truncated: result.truncated,
      };
    } catch (err) {
      logWarn('[kimi-code] readFileContent failed for', path, err);
      if (
        isDaemonApiError(err) &&
        (err.code === FS_PATH_NOT_FOUND_CODE || err.code === FS_TOO_LARGE_CODE)
      ) {
        throw err;
      }
      return null;
    }
  }

  let fileDiffAbortController: AbortController | undefined;

  async function loadFileDiff(path: string, opts?: { preserveCurrent?: boolean; root?: string }): Promise<void> {
    const sid = sessionsStore().activeSessionId;
    if (!sid) return;
    const root = opts?.root;
    const cacheKey = `${sid}:${root ?? ''}:${path}`;
    const requestSeq = ++fileDiffRequestSeq;
    fileDiffAbortController?.abort();
    const controller = new AbortController();
    fileDiffAbortController = controller;
    fileDiffLoadStartedSeq.value += 1;
    const preserve =
      opts?.preserveCurrent === true && selectedDiffPath.value === path && selectedDiffRoot.value === root && fileDiffLoadedKey.value === cacheKey;
    selectedDiffPath.value = path;
    selectedDiffRoot.value = root;
    if (preserve) {
      fileDiffRefreshing.value = true;
    } else {
      fileDiffLines.value = [];
      fileDiffTexts.value = null;
      fileDiffEmptyFile.value = false;
      fileDiffLoading.value = true;
    }
    const isCurrent = (): boolean =>
      requestSeq === fileDiffRequestSeq && selectedDiffPath.value === path && selectedDiffRoot.value === root && sessionsStore().activeSessionId === sid;
    const readPath = root === undefined ? path : resolveLocalPath(root, path);
    try {
      const api = getClientApi();
      const result = await api.getFileDiff(
        sid,
        path,
        root === undefined ? undefined : { root },
        { background: false, signal: controller.signal },
      );
      if (!isCurrent()) return;
      const rows = parseDiff(result.diff);
      if (rows.length === 0) {
        const file = await readFileContent(readPath).catch(() => null);
        if (!isCurrent()) return;
        fileDiffLines.value = rows;
        fileDiffEmptyFile.value = file !== null && file.size === 0;
        fileDiffLoadedSeq.value += 1;
        fileDiffLoadedKey.value = cacheKey;
        return;
      }
      if (!preserve) fileDiffLines.value = rows;
      const texts = await buildFullDiffTexts(rows, {
        truncated: result.truncated,
        readNewText: async () => {
          const file = await readFileContent(readPath).catch(() => null);
          if (!file || file.isBinary || file.encoding !== 'utf-8') return null;
          return file.content;
        },
      });
      if (!isCurrent()) return;
      fileDiffLines.value = rows;
      fileDiffTexts.value = texts;
      fileDiffLoadedSeq.value += 1;
      fileDiffLoadedKey.value = cacheKey;
    } catch (err) {
      if (requestSeq === fileDiffRequestSeq && selectedDiffPath.value === path && !preserve) fileDiffLines.value = [];
      logWarn('[loadFileDiff] diff unavailable for', path, err);
    } finally {
      if (requestSeq === fileDiffRequestSeq) {
        fileDiffLoading.value = false;
        fileDiffRefreshing.value = false;
      }
    }
  }

  function clearFileDiff(): void {
    fileDiffAbortController?.abort();
    fileDiffAbortController = undefined;
    selectedDiffPath.value = null;
    selectedDiffRoot.value = undefined;
    fileDiffLines.value = [];
    fileDiffTexts.value = null;
    fileDiffEmptyFile.value = false;
    fileDiffLoading.value = false;
    fileDiffRefreshing.value = false;
    fileDiffLoadedKey.value = null;
  }

  function nextGitStatusRequestSeq(requestKey: string): number {
    const next = (gitStatusRequestSeqBySessionRoot.get(requestKey) ?? 0) + 1;
    gitStatusRequestSeqBySessionRoot.set(requestKey, next);
    return next;
  }

  function isGitStatusRequestCurrent(requestKey: string, requestSeq: number): boolean {
    return gitStatusRequestSeqBySessionRoot.get(requestKey) === requestSeq;
  }

  function setSessionGitStatus(sessionId: string, status: GitStatusEntry): void {
    gitStatusBySession.value[sessionId] = status;
  }

  function setSessionRootGitStatus(sessionId: string, root: string, status: GitStatusEntry): void {
    gitStatusBySessionRoot.value[sessionId] = { ...gitStatusBySessionRoot.value[sessionId], [root]: status };
  }

  function gitStatusForRoot(sessionId: string, root: string): GitStatusEntry | undefined {
    return gitStatusBySessionRoot.value[sessionId]?.[root];
  }

  function clearSessionGitStatus(sid: string): void {
    delete gitStatusBySession.value[sid];
    delete gitStatusBySessionRoot.value[sid];
    for (const key of gitStatusRequestSeqBySessionRoot.keys()) {
      if (key.startsWith(`${sid}\0`)) gitStatusRequestSeqBySessionRoot.delete(key);
    }
  }

  const fileTreeBySession = ref<Record<string, FileTreeSessionState>>({});
  const fileTreeSeqs = new Map<string, number>();
  const fileTreeRootByWorkspace = ref<Record<string, string>>({});

  function resolveFileTreeRoot(workspaceId: string | null, roots: readonly string[], cwd: string): string {
    const remembered = workspaceId === null ? undefined : fileTreeRootByWorkspace.value[workspaceId];
    return remembered !== undefined && roots.includes(remembered) ? remembered : (roots[0] ?? cwd);
  }

  function selectFileTreeRoot(workspaceId: string | null, roots: readonly string[], root: string, cwd: string): void {
    if (workspaceId === null || root === resolveFileTreeRoot(workspaceId, roots, cwd) || !roots.includes(root)) return;
    fileTreeRootByWorkspace.value = { ...fileTreeRootByWorkspace.value, [workspaceId]: root };
    track('file_tree_root_switched', {});
  }

  function fileTreeState(sid: string): FileTreeSessionState {
    if (fileTreeBySession.value[sid] === undefined) {
      fileTreeBySession.value[sid] = emptyFileTreeSessionState();
    }
    return fileTreeBySession.value[sid]!;
  }

  function isFileTreeLoading(sid: string, path: string): boolean {
    return fileTreeBySession.value[sid]?.loading[path] === true;
  }

  function nextFileTreeSeq(key: string): number {
    const seq = (fileTreeSeqs.get(key) ?? 0) + 1;
    fileTreeSeqs.set(key, seq);
    return seq;
  }

  function isFileTreeSeqCurrent(sid: string, key: string, seq: number): boolean {
    return fileTreeSeqs.get(key) === seq && fileTreeBySession.value[sid] !== undefined;
  }

  function beginFileTreeLoad(sid: string, path: string): void {
    const state = fileTreeState(sid);
    state.loading[path] = true;
    state.failed[path] = false;
  }

  function commitFileTreeChildren(sid: string, key: string, seq: number, path: string, items: FsEntry[]): void {
    if (!isFileTreeSeqCurrent(sid, key, seq)) return;
    fileTreeBySession.value[sid]!.children[path] = items;
  }

  function failFileTreeLoad(sid: string, path: string): void {
    const state = fileTreeBySession.value[sid];
    if (state !== undefined) state.failed[path] = true;
  }

  function endFileTreeLoad(sid: string, key: string, seq: number, path: string): void {
    if (!isFileTreeSeqCurrent(sid, key, seq)) return;
    fileTreeBySession.value[sid]!.loading[path] = false;
  }

  function isFileTreeExpanded(sid: string, path: string): boolean {
    return fileTreeBySession.value[sid]?.expanded[path] === true;
  }

  function setFileTreeExpanded(sid: string, path: string, expanded: boolean): void {
    const state = fileTreeState(sid);
    if (expanded) state.expanded[path] = true;
    else delete state.expanded[path];
  }

  function hasFileTreeChildren(sid: string, path: string): boolean {
    return fileTreeBySession.value[sid]?.children[path] !== undefined;
  }

  function pruneFileTreeForRefresh(sid: string): string[] {
    const paths = new Set<string>(['.']);
    const state = fileTreeBySession.value[sid];
    if (state === undefined) return [...paths];
    for (const [path, on] of Object.entries(state.expanded)) {
      if (on) paths.add(path);
    }
    for (const path of Object.keys(state.children)) {
      if (!paths.has(path)) delete state.children[path];
    }
    return [...paths];
  }

  function invalidateSessionFileTree(sid: string): boolean {
    const tree = fileTreeBySession.value[sid];
    if (tree === undefined) return false;
    for (const [key, seq] of fileTreeSeqs) {
      if (key.startsWith(`${sid}:`)) fileTreeSeqs.set(key, seq + 1);
    }
    for (const path of Object.keys(tree.loading)) delete tree.loading[path];
    return true;
  }

  function clearSessionFileTree(sid: string): void {
    delete fileTreeBySession.value[sid];
    for (const key of [...fileTreeSeqs.keys()]) {
      if (key.startsWith(`${sid}:`)) fileTreeSeqs.delete(key);
    }
    delete filePreviewTargetBySession.value[sid];
  }

  const filePreviewTargetBySession = ref<Record<string, FilePreviewRequest | null>>({});

  function filePreviewTargetOf(sid: string): FilePreviewRequest | null {
    return filePreviewTargetBySession.value[sid] ?? null;
  }

  function setFilePreviewTarget(sid: string, target: FilePreviewRequest | null): void {
    filePreviewTargetBySession.value[sid] = target;
  }

  return {
    selectedDiffPath,
    selectedDiffRoot,
    fileDiffLines,
    fileDiffLoading,
    fileDiffTexts,
    fileDiffEmptyFile,
    fileDiffLoadedSeq,
    fileDiffLoadStartedSeq,
    fileDiffRefreshing,
    gitStatusBySession,
    gitStatusBySessionRoot,
    readFileContent,
    loadFileDiff,
    clearFileDiff,
    nextGitStatusRequestSeq,
    isGitStatusRequestCurrent,
    setSessionGitStatus,
    setSessionRootGitStatus,
    gitStatusForRoot,
    clearSessionGitStatus,
    fileTreeBySession,
    fileTreeRootByWorkspace,
    resolveFileTreeRoot,
    selectFileTreeRoot,
    isFileTreeLoading,
    nextFileTreeSeq,
    isFileTreeSeqCurrent,
    beginFileTreeLoad,
    commitFileTreeChildren,
    failFileTreeLoad,
    endFileTreeLoad,
    isFileTreeExpanded,
    setFileTreeExpanded,
    hasFileTreeChildren,
    pruneFileTreeForRefresh,
    invalidateSessionFileTree,
    clearSessionFileTree,
    filePreviewTargetOf,
    setFilePreviewTarget,
  };
});

export function filesStore() {
  return useFilesStore(clientPinia);
}
