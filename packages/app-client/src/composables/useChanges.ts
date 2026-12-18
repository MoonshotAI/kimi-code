import {
  isDaemonApiError,
  type GitChangeScope,
  type GitFileChange,
  type GitFileStatusCode,
  type GitLineStats,
  type GitRevisionChanges,
  type GitStatusEntry,
  type TurnFileHistoryChange,
} from '@moonshot-ai/app-core/api';
import { buildWholeFileDiffLines, parseDiff } from '@moonshot-ai/app-core/client';
import { logWarn, pathRelativeTo, resolveLocalPath } from '@moonshot-ai/app-core/lib';
import { getClientApi } from '../client/api';
import {
  changesScopeToken,
  changesStore,
  changesViewKey,
  fileStageState,
  isGeneratedChangePath,
  type ChangesPanelScope,
  type TurnDiffUnavailable,
} from '../stores/changes';

const FS_PATH_NOT_FOUND_CODE = 40409;

const viewControllers = new Map<string, AbortController>();
const diffControllers = new Map<string, AbortController>();
const pendingDiffs = new Map<string, { seq: number; contextLines: number | undefined }>();
const summaryMemo = new Map<string, Map<string, ChangeFileSummary>>();
const fileEtags = new Map<string, string>();

export interface ChangeFileSummary {
  path: string;
  sourcePath?: string;
  originalPath?: string;
  turnNumber?: number;
  status: 'modified' | 'added' | 'deleted' | 'renamed' | 'conflicted' | 'untracked';
  stagedState: 'all' | 'part' | 'none';
  additions: number | null;
  deletions: number | null;
  binary?: boolean;
  oversize?: boolean;
  generated: boolean;
}

function hashText(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${text.length.toString(36)}.${(h2 >>> 0).toString(36)}.${(h1 >>> 0).toString(36)}`;
}

function diffHash(...parts: readonly unknown[]): string {
  return parts.map((part) => (typeof part === 'string' ? hashText(part) : String(part))).join(':');
}

function statusSignature(status: GitStatusEntry): string {
  return JSON.stringify([
    status.branch,
    status.head ?? null,
    status.detached ?? null,
    status.upstream ?? null,
    status.ahead,
    status.behind,
    status.additions,
    status.deletions,
    status.files ?? status.entries,
  ]);
}

function sameSummary(a: ChangeFileSummary, b: ChangeFileSummary): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)] as (keyof ChangeFileSummary)[]);
  for (const key of keys) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

function reuseSummaries(key: string, list: ChangeFileSummary[]): ChangeFileSummary[] {
  const previous = summaryMemo.get(key);
  const next = new Map<string, ChangeFileSummary>();
  const result = list.map((item) => {
    const old = previous?.get(item.path);
    const kept = old !== undefined && sameSummary(old, item) ? old : item;
    next.set(item.path, kept);
    return kept;
  });
  summaryMemo.set(key, next);
  return result;
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function statusFromCode(code: GitFileStatusCode): ChangeFileSummary['status'] {
  switch (code) {
    case 'conflicted':
      return 'conflicted';
    case 'added':
    case 'untracked':
      return 'added';
    case 'deleted':
      return 'deleted';
    case 'renamed':
    case 'copied':
      return 'renamed';
    case 'modified':
    case 'typechange':
    case 'unchanged':
      return 'modified';
  }
}

function statsOf(
  scope: ChangesPanelScope,
  file: GitFileChange,
): { additions: number | null; deletions: number | null; binary?: boolean } {
  let stats: GitLineStats | undefined;
  if (scope === 'staged' || scope === 'commit' || scope === 'branch') {
    stats = file.stagedStats ?? file.uncommittedStats;
  } else if (scope === 'unstaged') {
    stats = file.unstagedStats;
  } else if (file.worktreeStatus === 'untracked' && file.indexStatus === 'unchanged') {
    stats = file.unstagedStats;
  } else {
    stats = file.uncommittedStats;
  }
  if (stats === undefined) {
    const hasDetailed = file.stagedStats !== undefined || file.unstagedStats !== undefined;
    return {
      additions: hasDetailed ? 0 : null,
      deletions: hasDetailed ? 0 : null,
      binary: file.stagedStats?.binary === true || file.unstagedStats?.binary === true ? true : undefined,
    };
  }
  return {
    additions: stats.additions,
    deletions: stats.deletions,
    binary: stats.binary === true || file.stagedStats?.binary === true || file.unstagedStats?.binary === true ? true : undefined,
  };
}

function summarizeGitFile(file: GitFileChange, scope: ChangesPanelScope): ChangeFileSummary | null {
  const stageState = fileStageState(file);
  if (scope === 'staged' && stageState === 'none') return null;
  if (scope === 'unstaged' && file.worktreeStatus === 'unchanged') return null;

  let status: ChangeFileSummary['status'];
  if (file.indexStatus === 'conflicted' || file.worktreeStatus === 'conflicted') {
    status = 'conflicted';
  } else if (scope === 'unstaged') {
    status = statusFromCode(file.worktreeStatus);
  } else if (scope === 'staged' || scope === 'commit' || scope === 'branch') {
    status = statusFromCode(file.indexStatus);
  } else {
    const code = file.worktreeStatus !== 'unchanged' ? file.worktreeStatus : file.indexStatus;
    status = statusFromCode(code);
  }

  const stats = statsOf(scope, file);
  return {
    path: file.path,
    originalPath: file.renamedFrom,
    status,
    stagedState: stageState,
    additions: stats.additions,
    deletions: stats.deletions,
    binary: stats.binary,
    generated: isGeneratedChangePath(file.path),
  };
}

function relativeTurnPath(path: string, root: string | undefined, cwd: string | undefined): string {
  const base = root ?? cwd;
  if (!base || !/^(?:\/|[a-zA-Z]:[\\/]|\\\\)/.test(path)) return path.replace(/\\/g, '/');
  const rel = pathRelativeTo(path, base);
  return rel !== null && rel !== '' ? rel : path.replace(/\\/g, '/');
}

function summarizeTurnFile(
  change: TurnFileHistoryChange,
  root: string | undefined,
  cwd: string | undefined,
  turnNumber: number | null,
): ChangeFileSummary {
  const path = relativeTurnPath(change.path, root, cwd);
  return {
    path,
    sourcePath: change.path,
    turnNumber: turnNumber ?? undefined,
    status: change.status,
    stagedState: 'none',
    additions: change.binary || change.oversize ? null : change.additions,
    deletions: change.binary || change.oversize ? null : change.deletions,
    binary: change.binary,
    oversize: change.oversize,
    generated: isGeneratedChangePath(path),
  };
}

export function useChanges() {
  const store = changesStore();

  function effectiveBaseRef(key: string): string | undefined {
    const view = store.viewOf(key);
    return view.baseRef ?? view.status?.defaultBranch ?? undefined;
  }

  function changeFilesOf(key: string, cwd?: string): ChangeFileSummary[] {
    return reuseSummaries(`${key}\0${cwd ?? ''}`, summarizeView(key, cwd));
  }

  function summarizeView(key: string, cwd?: string): ChangeFileSummary[] {
    const view = store.viewOf(key);
    const root = key.split('\0')[1] || undefined;
    if (view.scope === 'turn') {
      const turnChanges = view.turnChanges;
      if (!Array.isArray(turnChanges)) return [];
      const singleTurn = view.turnNumbers.length === 1 ? view.turnNumbers[0]! : view.turnNumber;
      const byPath = new Map<string, ChangeFileSummary>();
      for (const change of turnChanges as readonly (TurnFileHistoryChange & { daemonTurnId?: number })[]) {
        const item = summarizeTurnFile(change, root, cwd, change.daemonTurnId ?? singleTurn ?? null);
        byPath.set(item.path, item);
      }
      return [...byPath.values()];
    }
    if (view.scope === 'commit' || view.scope === 'branch') {
      const revision: GitRevisionChanges | null = view.revision;
      if (!revision) return [];
      return revision.files.flatMap((file) => {
        const item = summarizeGitFile(file, view.scope);
        return item === null ? [] : [item];
      });
    }
    const status = view.status;
    if (!status) return [];
    if (Array.isArray(status.files)) {
      return status.files.flatMap((file) => {
        const item = summarizeGitFile(file, view.scope);
        return item === null ? [] : [item];
      });
    }
    return Object.entries(status.entries).map(([path, state]) => ({
      path,
      status: state === 'untracked' ? 'added' : state === 'conflicted' ? 'conflicted' : state === 'deleted' ? 'deleted' : state === 'renamed' ? 'renamed' : state === 'added' ? 'added' : 'modified',
      stagedState: 'none',
      additions: null,
      deletions: null,
      generated: isGeneratedChangePath(path),
    }));
  }

  async function loadChanges(
    sessionId: string,
    opts?: { root?: string; refresh?: boolean; turnNumber?: number },
  ): Promise<void> {
    const root = opts?.root;
    const key = changesViewKey(sessionId, root);
    if (opts?.turnNumber !== undefined && store.viewOf(key).turnNumber !== opts.turnNumber) {
      store.setScope(key, store.viewOf(key).scope, { turnNumber: opts.turnNumber });
    }
    const view = store.viewOf(key);
    const scope = view.scope;
    let commitSha = view.commitSha;
    const seq = store.beginViewLoad(key, opts?.refresh === true);
    viewControllers.get(key)?.abort();
    const controller = new AbortController();
    viewControllers.set(key, controller);
    const signal = controller.signal;

    try {
      const api = getClientApi();
      const statusPromise = api.getGitStatus(
        sessionId,
        {
          root,
          includePullRequest: scope !== 'commit' && scope !== 'branch' && scope !== 'turn',
          includeUntracked: true,
          includeFileDetails: true,
          includeRepoOperation: true,
          commitLimit: 50,
          includeRefs: true,
        },
        { signal },
      );

      if (scope === 'turn') {
        const turnNumber = view.turnNumber;
        const segments = view.turnNumbers.length > 0 ? view.turnNumbers : turnNumber === null ? [] : [turnNumber];
        const [status, segmentResults] = await Promise.all([
          statusPromise.catch(() => null),
          Promise.all(
            segments.map(async (seg) => {
              const result = await api.getTurnFileChanges(sessionId, seg, { signal });
              if (result === 'unrecorded') return [];
              return result.map((change) => ({ ...change, daemonTurnId: seg }));
            }),
          ),
        ]);
        if (signal.aborted || !store.isViewSeqCurrent(key, seq)) return;
        if (status) store.viewOf(key).status = status;
        store.markDiffsStale(key);
        store.commitTurnChanges(key, seq, segmentResults.flat());
        store.applyDefaultCollapse(key, changeFilesOf(key).map((f) => f.path));
        return;
      }

      const status = await statusPromise;
      if (signal.aborted || !store.isViewSeqCurrent(key, seq)) return;
      if (scope === 'commit' && !commitSha && status.commits && status.commits.length > 0) {
        commitSha = status.commits[0]!.sha;
        store.viewOf(key).commitSha = commitSha;
      }

      let revision: GitRevisionChanges | null = null;
      if (scope === 'commit') {
        if (commitSha) {
          const res = await api.getGitStatus(
            sessionId,
            { root, includePullRequest: false, revision: { scope: 'commit', ref: commitSha } },
            { signal },
          );
          revision = res.revision ?? null;
        }
      } else if (scope === 'branch') {
        const base = view.baseRef ?? status.defaultBranch;
        if (base) {
          const res = await api.getGitStatus(
            sessionId,
            { root, includePullRequest: false, revision: { scope: 'branch', base } },
            { signal },
          );
          revision = res.revision ?? null;
        }
      }
      if (signal.aborted || !store.isViewSeqCurrent(key, seq)) return;
      store.markDiffsStale(key);
      store.commitStatus(key, seq, status, revision);
      store.applyDefaultCollapse(key, changeFilesOf(key).map((f) => f.path));
    } catch (error) {
      if (isAbort(error) || signal.aborted || !store.isViewSeqCurrent(key, seq)) return;
      logWarn('[useChanges] loadChanges failed', error);
      store.failViewLoad(key, seq, errorMessage(error));
    }
  }

  async function loadChangeDiff(
    sessionId: string,
    path: string,
    opts?: {
      root?: string;
      cwd?: string;
      sourcePath?: string;
      originalPath?: string;
      turnNumber?: number;
      binary?: boolean;
      oversize?: boolean;
      contextLines?: number;
      force?: boolean;
      revalidate?: boolean;
      partlyStaged?: boolean;
    },
  ): Promise<void> {
    const key = changesViewKey(sessionId, opts?.root);
    const view = store.viewOf(key);
    const scope = view.scope;
    const commitSha = view.commitSha;
    const baseRef = effectiveBaseRef(key);
    const turnNumber = opts?.turnNumber ?? (view.turnNumbers.length === 1 ? view.turnNumbers[0]! : view.turnNumber);
    const cacheKey = store.diffCacheKey(key, changesScopeToken(view), path);
    const existing = store.diffOf(cacheKey);
    const contextMatches = (contextLines: number | undefined): boolean =>
      opts?.contextLines === undefined || contextLines === opts.contextLines;
    const settled = existing !== undefined && !existing.loading && !existing.error && contextMatches(existing.contextLines);
    if (!opts?.force && !opts?.revalidate) {
      if (settled && !store.isDiffStale(cacheKey)) return;
      const pending = pendingDiffs.get(cacheKey);
      if (pending !== undefined && store.isDiffSeqFresh(cacheKey, pending.seq) && contextMatches(pending.contextLines)) return;
    }

    const mode = !opts?.force && settled ? 'silent' : existing !== undefined && existing.lines.length > 0 ? 'preserve' : 'reset';
    const seq = store.beginDiffLoad(cacheKey, mode);
    diffControllers.get(cacheKey)?.abort();
    const controller = new AbortController();
    diffControllers.set(cacheKey, controller);
    pendingDiffs.set(cacheKey, { seq, contextLines: opts?.contextLines });
    const signal = controller.signal;

    try {
      const api = getClientApi();
      if (scope === 'turn') {
        if (opts?.binary) {
          if (!signal.aborted) store.commitDiff(cacheKey, seq, { lines: [], binary: true, unavailable: 'binary', hash: 'binary' });
          return;
        }
        if (opts?.oversize) {
          if (!signal.aborted) store.commitDiff(cacheKey, seq, { lines: [], unavailable: 'oversize', hash: 'oversize' });
          return;
        }
        if (turnNumber === null || turnNumber === undefined) {
          if (!signal.aborted) store.commitDiff(cacheKey, seq, { lines: [], unavailable: 'missing', hash: 'missing' });
          return;
        }
        const readPath = opts?.sourcePath ?? path;
        const [start, end] = await Promise.all([
          api.getTurnFileContent(sessionId, turnNumber, readPath, 'start'),
          api.getTurnFileContent(sessionId, turnNumber, readPath, 'end'),
        ]);
        if (signal.aborted) return;
        if (!start || !end) {
          store.commitDiff(cacheKey, seq, { lines: [], unavailable: 'missing', hash: 'missing' });
          return;
        }
        if (start.binary || end.binary) {
          store.commitDiff(cacheKey, seq, { lines: [], binary: true, unavailable: 'binary', hash: 'binary' });
          return;
        }
        const before = start.content ?? '';
        const after = end.content ?? '';
        const hash = diffHash('turn', before, after);
        if (keepsShownDiff(cacheKey, seq, hash)) return;
        let unavailable: TurnDiffUnavailable | undefined;
        const lines = buildWholeFileDiffLines(before, after, (detail) => {
          unavailable = detail.reason === 'timeout' ? 'timeout' : 'oversize';
        });
        if (signal.aborted) return;
        if (lines === null) {
          store.commitDiff(cacheKey, seq, { lines: [], unavailable: unavailable ?? 'oversize', hash });
          return;
        }
        store.commitDiff(cacheKey, seq, { lines, emptyFile: before === '' && after === '', hash });
        return;
      }

      const gitScope: GitChangeScope = scope;
      const result = await api.getFileDiff(
        sessionId,
        path,
        {
          root: opts?.root,
          scope: gitScope,
          ref: gitScope === 'commit' ? commitSha ?? undefined : undefined,
          base: gitScope === 'branch' ? baseRef : undefined,
          contextLines: opts?.contextLines,
          originalPath: opts?.originalPath,
        },
        { signal },
      );
      if (signal.aborted) return;
      const lines = parseDiff(result.diff);
      let emptyFile = false;
      if (lines.length === 0 && !result.binary && gitScope === 'uncommitted') {
        const readPath = opts?.root === undefined ? path : resolveLocalPath(opts.root, path);
        const file = await api.readFile(sessionId, { path: readPath, length: 1 }).catch(() => null);
        if (signal.aborted) return;
        emptyFile = file !== null && file.size === 0;
      }
      let stagedLines;
      let stagedDiff: string | null = null;
      if (gitScope === 'uncommitted' && opts?.partlyStaged) {
        const staged = await api.getFileDiff(
          sessionId,
          path,
          { root: opts?.root, scope: 'staged', originalPath: opts?.originalPath },
          { signal },
        ).catch(() => null);
        if (signal.aborted) return;
        if (staged) {
          stagedDiff = staged.diff;
          stagedLines = parseDiff(staged.diff);
        }
      }
      const hash = diffHash(result.diff, result.binary === true, result.truncated, emptyFile, stagedDiff ?? '-', opts?.contextLines ?? '-');
      if (keepsShownDiff(cacheKey, seq, hash)) return;
      store.commitDiff(cacheKey, seq, {
        lines,
        binary: result.binary,
        truncated: result.truncated,
        emptyFile,
        stagedLines,
        contextLines: opts?.contextLines,
        hash,
      });
    } catch (error) {
      if (isAbort(error) || signal.aborted) return;
      if (isDaemonApiError(error) && error.code === FS_PATH_NOT_FOUND_CODE) {
        store.commitDiff(cacheKey, seq, { lines: [], unavailable: 'missing', hash: 'missing' });
        return;
      }
      logWarn('[useChanges] loadChangeDiff failed for', path, error);
      store.failDiff(cacheKey, seq, errorMessage(error));
    } finally {
      if (pendingDiffs.get(cacheKey)?.seq === seq) pendingDiffs.delete(cacheKey);
      if (diffControllers.get(cacheKey) === controller) diffControllers.delete(cacheKey);
    }
  }

  function keepsShownDiff(cacheKey: string, seq: number, hash: string): boolean {
    const existing = store.diffOf(cacheKey);
    if (existing === undefined || existing.loading || existing.error || existing.hash !== hash) return false;
    store.commitDiff(cacheKey, seq, existing);
    return true;
  }

  function selectScope(
    sessionId: string,
    scope: ChangesPanelScope,
    opts?: { root?: string; commitSha?: string | null; baseRef?: string | null; turnNumber?: number | null },
  ): Promise<void> {
    const key = changesViewKey(sessionId, opts?.root);
    store.setScope(key, scope, opts);
    if (scope === 'commit' && !(opts?.commitSha ?? store.viewOf(key).commitSha)) {
      const commits = store.viewOf(key).status?.commits;
      if (commits && commits.length > 0) store.setScope(key, scope, { commitSha: commits[0]!.sha });
    }
    return loadChanges(sessionId, { root: opts?.root });
  }

  function refreshChanges(sessionId: string, opts?: { root?: string; silent?: boolean }): Promise<void> {
    return loadChanges(sessionId, { root: opts?.root, refresh: opts?.silent !== true });
  }

  async function probeChanges(sessionId: string, opts?: { root?: string }): Promise<boolean> {
    const root = opts?.root;
    const key = changesViewKey(sessionId, root);
    const idle = (): GitStatusEntry | null => {
      const view = store.peekView(key);
      return view?.status && !view.loading && !view.refreshing ? view.status : null;
    };
    if (idle() === null) return false;
    const status = await getClientApi().getGitStatus(sessionId, {
      root,
      includePullRequest: false,
      includeUntracked: true,
      includeFileDetails: true,
    });
    const shown = idle();
    if (shown === null || statusSignature(status) === statusSignature(shown)) return false;
    await loadChanges(sessionId, { root });
    return true;
  }

  async function probeFileChanges(sessionId: string, paths: readonly string[], opts?: { root?: string }): Promise<string[]> {
    const root = opts?.root;
    const key = changesViewKey(sessionId, root);
    const api = getClientApi();
    const changed = await Promise.all(
      paths.map(async (path) => {
        const readPath = root === undefined ? path : resolveLocalPath(root, path);
        const file = await api.readFile(sessionId, { path: readPath, length: 1 }).catch(() => null);
        if (file === null) return null;
        const memoKey = `${key}\0${path}`;
        if (fileEtags.get(memoKey) === file.etag) return null;
        fileEtags.set(memoKey, file.etag);
        return path;
      }),
    );
    return changed.filter((path): path is string => path !== null);
  }

  function disposeSession(sessionId: string): void {
    const prefix = `${sessionId}\0`;
    for (const [key, controller] of viewControllers) {
      if (key === sessionId || key.startsWith(prefix)) {
        controller.abort();
        viewControllers.delete(key);
      }
    }
    for (const [key, controller] of diffControllers) {
      if (key.startsWith(prefix)) {
        controller.abort();
        diffControllers.delete(key);
      }
    }
    for (const map of [pendingDiffs, summaryMemo, fileEtags]) {
      for (const key of map.keys()) {
        if (key.startsWith(prefix)) map.delete(key);
      }
    }
    store.$resetSession(sessionId);
  }

  return {
    effectiveBaseRef,
    changeFilesOf,
    loadChanges,
    loadChangeDiff,
    selectScope,
    refreshChanges,
    probeChanges,
    probeFileChanges,
    disposeSession,
  };
}

export function refreshChangesForSession(sessionId: string): void {
  const store = changesStore();
  const prefix = `${sessionId}\0`;
  const roots: Array<string | undefined> = [];
  for (const key of Object.keys(store.views)) {
    if (key === sessionId || key.startsWith(prefix)) {
      const root = key.slice(sessionId.length + 1);
      roots.push(root === '' ? undefined : root);
    }
  }
  if (roots.length === 0) return;
  const { refreshChanges } = useChanges();
  for (const root of roots) {
    void refreshChanges(sessionId, { root, silent: true });
  }
}
