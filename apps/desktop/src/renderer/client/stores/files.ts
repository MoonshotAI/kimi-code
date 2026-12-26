import { ref } from 'vue';
import { defineStore } from 'pinia';
import type { FsEntry } from '../../core/api';
import type { DiffViewLine, DiffFullTexts, FilePreviewRequest } from '../../core/client';
import type { GitStatusEntry } from '../client/types';
import { track } from '../contracts';
import { clientPinia } from './pinia';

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

export type GitStatusReading = 'loading' | 'failed' | 'unavailable' | 'ready';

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
  const selectedDiffAgentId = ref<string | undefined>();

  const gitStatusBySession = ref<Record<string, GitStatusEntry>>({});
  const gitStatusBySessionRoot = ref<Record<string, Record<string, GitStatusEntry>>>({});
  const gitStatusByAgentKey = ref<Record<string, GitStatusEntry>>({});
  const gitStatusLoadingAgentKeys = ref<ReadonlySet<string>>(new Set());
  const gitStatusProblems = ref<Record<string, 'failed' | 'unavailable'>>({});
  const gitStatusRequestSeqBySessionRoot = new Map<string, number>();
  let gitStatusRequestSeq = 0;

  let fileDiffAbortController: AbortController | undefined;

  function beginFileDiffLoad(
    sid: string,
    path: string,
    root: string | undefined,
    preserveCurrent: boolean,
    agentId?: string,
  ): { requestSeq: number; cacheKey: string; preserve: boolean; signal: AbortSignal } {
    const cacheKey = `${sid}:${agentId ?? ''}:${root ?? ''}:${path}`;
    const requestSeq = ++fileDiffRequestSeq;
    fileDiffAbortController?.abort();
    const controller = new AbortController();
    fileDiffAbortController = controller;
    fileDiffLoadStartedSeq.value += 1;
    const preserve =
      preserveCurrent && selectedDiffPath.value === path && selectedDiffRoot.value === root && fileDiffLoadedKey.value === cacheKey;
    selectedDiffPath.value = path;
    selectedDiffRoot.value = root;
    selectedDiffAgentId.value = agentId;
    if (preserve) {
      fileDiffRefreshing.value = true;
    } else {
      fileDiffLines.value = [];
      fileDiffTexts.value = null;
      fileDiffEmptyFile.value = false;
      fileDiffLoading.value = true;
    }
    return { requestSeq, cacheKey, preserve, signal: controller.signal };
  }

  function isFileDiffRequestCurrent(requestSeq: number, path: string, root: string | undefined): boolean {
    return requestSeq === fileDiffRequestSeq && selectedDiffPath.value === path && selectedDiffRoot.value === root;
  }

  function setFileDiffLines(rows: DiffViewLine[]): void {
    fileDiffLines.value = rows;
  }

  function commitEmptyFileDiff(requestSeq: number, cacheKey: string, rows: DiffViewLine[], emptyFile: boolean): void {
    if (requestSeq !== fileDiffRequestSeq) return;
    fileDiffLines.value = rows;
    fileDiffEmptyFile.value = emptyFile;
    fileDiffLoadedSeq.value += 1;
    fileDiffLoadedKey.value = cacheKey;
  }

  function commitFileDiff(requestSeq: number, cacheKey: string, rows: DiffViewLine[], texts: DiffFullTexts | null): void {
    if (requestSeq !== fileDiffRequestSeq) return;
    fileDiffLines.value = rows;
    fileDiffTexts.value = texts;
    fileDiffLoadedSeq.value += 1;
    fileDiffLoadedKey.value = cacheKey;
  }

  function failFileDiffLoad(requestSeq: number, path: string, preserve: boolean): void {
    if (requestSeq === fileDiffRequestSeq && selectedDiffPath.value === path && !preserve) fileDiffLines.value = [];
  }

  function finishFileDiffLoad(requestSeq: number): void {
    if (requestSeq !== fileDiffRequestSeq) return;
    fileDiffLoading.value = false;
    fileDiffRefreshing.value = false;
  }

  function clearFileDiff(): void {
    fileDiffAbortController?.abort();
    fileDiffAbortController = undefined;
    selectedDiffPath.value = null;
    selectedDiffRoot.value = undefined;
    selectedDiffAgentId.value = undefined;
    fileDiffLines.value = [];
    fileDiffTexts.value = null;
    fileDiffEmptyFile.value = false;
    fileDiffLoading.value = false;
    fileDiffRefreshing.value = false;
    fileDiffLoadedKey.value = null;
  }

  function nextGitStatusRequestSeq(requestKey: string): number {
    const next = ++gitStatusRequestSeq;
    gitStatusRequestSeqBySessionRoot.set(requestKey, next);
    if (gitStatusProblems.value[requestKey] === 'failed') delete gitStatusProblems.value[requestKey];
    return next;
  }

  function isGitStatusRequestCurrent(requestKey: string, requestSeq: number): boolean {
    return gitStatusRequestSeqBySessionRoot.get(requestKey) === requestSeq;
  }

  function setSessionGitStatus(sessionId: string, status: GitStatusEntry): void {
    gitStatusBySession.value[sessionId] = status;
    delete gitStatusProblems.value[sessionId];
  }

  function setSessionRootGitStatus(sessionId: string, root: string, status: GitStatusEntry): void {
    gitStatusBySessionRoot.value[sessionId] = { ...gitStatusBySessionRoot.value[sessionId], [root]: status };
    delete gitStatusProblems.value[`${sessionId}\0${root}`];
  }

  function setGitStatusProblem(requestKey: string, problem: 'failed' | 'unavailable'): void {
    gitStatusProblems.value[requestKey] = problem;
  }

  function gitStatusReading(sessionId: string, root?: string): GitStatusReading {
    const problem = gitStatusProblems.value[root === undefined ? sessionId : `${sessionId}\0${root}`];
    if (problem !== undefined) return problem;
    const status = root === undefined ? gitStatusBySession.value[sessionId] : gitStatusForRoot(sessionId, root);
    return status === undefined ? 'loading' : 'ready';
  }

  function gitStatusForRoot(sessionId: string, root: string): GitStatusEntry | undefined {
    return gitStatusBySessionRoot.value[sessionId]?.[root];
  }

  function agentKey(sessionId: string, agentId: string): string {
    return `${sessionId}\0agent:${agentId}`;
  }

  function setAgentGitStatus(sessionId: string, agentId: string, status: GitStatusEntry): void {
    gitStatusByAgentKey.value = { ...gitStatusByAgentKey.value, [agentKey(sessionId, agentId)]: status };
  }

  function setAgentGitStatusLoading(sessionId: string, agentId: string, loading: boolean): void {
    const key = agentKey(sessionId, agentId);
    const next = new Set(gitStatusLoadingAgentKeys.value);
    if (loading) next.add(key);
    else next.delete(key);
    gitStatusLoadingAgentKeys.value = next;
  }

  function gitStatusForAgent(sessionId: string, agentId: string): GitStatusEntry | undefined {
    return gitStatusByAgentKey.value[agentKey(sessionId, agentId)];
  }

  function gitStatusLoadingForAgent(sessionId: string, agentId: string): boolean {
    return gitStatusLoadingAgentKeys.value.has(agentKey(sessionId, agentId));
  }

  function clearSessionGitStatus(sid: string): void {
    gitStatusByAgentKey.value = Object.fromEntries(
      Object.entries(gitStatusByAgentKey.value).filter(([key]) => !key.startsWith(`${sid}\0`)),
    );
    delete gitStatusBySession.value[sid];
    delete gitStatusBySessionRoot.value[sid];
    for (const key of Object.keys(gitStatusProblems.value)) {
      if (key === sid || key.startsWith(`${sid}\0`)) delete gitStatusProblems.value[key];
    }
    gitStatusRequestSeqBySessionRoot.delete(sid);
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
    selectedDiffAgentId,
    fileDiffLines,
    fileDiffLoading,
    fileDiffTexts,
    fileDiffEmptyFile,
    fileDiffLoadedSeq,
    fileDiffLoadStartedSeq,
    fileDiffRefreshing,
    gitStatusBySession,
    gitStatusBySessionRoot,
    beginFileDiffLoad,
    isFileDiffRequestCurrent,
    setFileDiffLines,
    commitEmptyFileDiff,
    commitFileDiff,
    failFileDiffLoad,
    finishFileDiffLoad,
    clearFileDiff,
    nextGitStatusRequestSeq,
    isGitStatusRequestCurrent,
    setSessionGitStatus,
    setSessionRootGitStatus,
    gitStatusForRoot,
    setAgentGitStatus,
    setAgentGitStatusLoading,
    gitStatusForAgent,
    gitStatusLoadingForAgent,
    setGitStatusProblem,
    gitStatusReading,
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
