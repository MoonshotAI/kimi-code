import {
  isDaemonApiError,
  type GitChangeScope,
  type GitFileChange,
  type GitRevisionChanges,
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

export interface ChangeFileSummary {
  path: string;
  sourcePath?: string;
  originalPath?: string;
  status: 'modified' | 'added' | 'deleted' | 'renamed' | 'conflicted' | 'untracked';
  stagedState: 'all' | 'part' | 'none';
  additions: number | null;
  deletions: number | null;
  binary?: boolean;
  oversize?: boolean;
  generated: boolean;
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function displayStatus(file: Pick<GitFileChange, 'indexStatus' | 'worktreeStatus'>): ChangeFileSummary['status'] {
  if (file.indexStatus === 'conflicted' || file.worktreeStatus === 'conflicted') return 'conflicted';
  const primary = file.indexStatus !== 'unchanged' ? file.indexStatus : file.worktreeStatus;
  if (primary === 'added' || primary === 'untracked') return 'added';
  if (primary === 'deleted') return 'deleted';
  if (primary === 'renamed' || primary === 'copied') return 'renamed';
  return 'modified';
}

function addStats(a: number, b: number | undefined): number {
  return a + (b ?? 0);
}

function summarizeGitFile(file: GitFileChange, scope: ChangesPanelScope): ChangeFileSummary | null {
  const stageState = fileStageState(file);
  if (scope === 'staged' && stageState === 'none') return null;
  if (scope === 'unstaged' && file.worktreeStatus === 'unchanged') return null;

  let additions: number | null = null;
  let deletions: number | null = null;
  if (scope === 'staged') {
    if (file.stagedStats) {
      additions = file.stagedStats.additions;
      deletions = file.stagedStats.deletions;
    }
  } else if (scope === 'unstaged') {
    if (file.unstagedStats) {
      additions = file.unstagedStats.additions;
      deletions = file.unstagedStats.deletions;
    }
  } else {
    if (file.stagedStats || file.unstagedStats) {
      additions = addStats(file.stagedStats?.additions ?? 0, file.unstagedStats?.additions);
      deletions = addStats(file.stagedStats?.deletions ?? 0, file.unstagedStats?.deletions);
    }
  }
  const binary = file.stagedStats?.binary === true || file.unstagedStats?.binary === true;
  const isUntrackedOnly = file.worktreeStatus === 'untracked' && file.indexStatus === 'unchanged';
  return {
    path: file.path,
    originalPath: file.renamedFrom,
    status: isUntrackedOnly && scope !== 'staged' ? 'added' : displayStatus(file),
    stagedState: stageState,
    additions,
    deletions,
    binary,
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
): ChangeFileSummary {
  const path = relativeTurnPath(change.path, root, cwd);
  return {
    path,
    sourcePath: change.path,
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
  const viewControllers = new Map<string, AbortController>();
  const diffControllers = new Map<string, AbortController>();

  function effectiveBaseRef(key: string): string | undefined {
    const view = store.viewOf(key);
    return view.baseRef ?? view.status?.defaultBranch ?? undefined;
  }

  function changeFilesOf(key: string, cwd?: string): ChangeFileSummary[] {
    const view = store.viewOf(key);
    const root = key.split('\0')[1] || undefined;
    if (view.scope === 'turn') {
      const turnChanges = view.turnChanges;
      if (!Array.isArray(turnChanges)) return [];
      return (turnChanges as readonly TurnFileHistoryChange[]).map((change) => summarizeTurnFile(change, root, cwd));
    }
    if (view.scope === 'commit' || view.scope === 'branch') {
      const revision: GitRevisionChanges | null = view.revision;
      if (!revision) return [];
      return revision.files.flatMap((file) => {
        const item = summarizeGitFile(file, 'commit');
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
    const commitSha = view.commitSha;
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
        const [status, turnResult] = await Promise.all([
          statusPromise.catch(() => null),
          turnNumber === null
            ? Promise.resolve([] as readonly TurnFileHistoryChange[])
            : api.getTurnFileChanges(sessionId, turnNumber, { signal }),
        ]);
        if (signal.aborted || !store.isViewSeqCurrent(key, seq)) return;
        if (status) store.viewOf(key).status = status;
        store.commitTurnChanges(key, seq, turnResult === 'unrecorded' ? 'unrecorded' : turnResult);
        store.applyDefaultCollapse(key, changeFilesOf(key).map((f) => f.path));
        return;
      }

      const status = await statusPromise;
      if (signal.aborted || !store.isViewSeqCurrent(key, seq)) return;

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
      store.commitStatus(key, seq, status, revision);
      if (opts?.refresh) store.invalidateDiffs(key);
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
      binary?: boolean;
      oversize?: boolean;
      contextLines?: number;
      force?: boolean;
      partlyStaged?: boolean;
    },
  ): Promise<void> {
    const key = changesViewKey(sessionId, opts?.root);
    const view = store.viewOf(key);
    const scope = view.scope;
    const commitSha = view.commitSha;
    const baseRef = effectiveBaseRef(key);
    const turnNumber = view.turnNumber;
    const cacheKey = store.diffCacheKey(key, changesScopeToken(view), path);
    const existing = store.diffOf(cacheKey);
    if (
      !opts?.force &&
      existing !== undefined &&
      !existing.loading &&
      !existing.error &&
      (opts?.contextLines === undefined || existing.contextLines === opts.contextLines)
    ) {
      return;
    }

    const seq = store.beginDiffLoad(cacheKey, existing !== undefined && existing.lines.length > 0);
    diffControllers.get(cacheKey)?.abort();
    const controller = new AbortController();
    diffControllers.set(cacheKey, controller);
    const signal = controller.signal;

    try {
      const api = getClientApi();
      if (scope === 'turn') {
        if (opts?.binary) {
          if (!signal.aborted) store.commitDiff(cacheKey, seq, { lines: [], binary: true, unavailable: 'binary' });
          return;
        }
        if (opts?.oversize) {
          if (!signal.aborted) store.commitDiff(cacheKey, seq, { lines: [], unavailable: 'oversize' });
          return;
        }
        if (turnNumber === null) {
          if (!signal.aborted) store.commitDiff(cacheKey, seq, { lines: [], unavailable: 'missing' });
          return;
        }
        const readPath = opts?.sourcePath ?? path;
        const [start, end] = await Promise.all([
          api.getTurnFileContent(sessionId, turnNumber, readPath, 'start'),
          api.getTurnFileContent(sessionId, turnNumber, readPath, 'end'),
        ]);
        if (signal.aborted) return;
        if (!start || !end) {
          store.commitDiff(cacheKey, seq, { lines: [], unavailable: 'missing' });
          return;
        }
        if (start.binary || end.binary) {
          store.commitDiff(cacheKey, seq, { lines: [], binary: true, unavailable: 'binary' });
          return;
        }
        const before = start.content ?? '';
        const after = end.content ?? '';
        let unavailable: TurnDiffUnavailable | undefined;
        const lines = buildWholeFileDiffLines(before, after, (detail) => {
          unavailable = detail.reason === 'timeout' ? 'timeout' : 'oversize';
        });
        if (signal.aborted) return;
        if (lines === null) {
          store.commitDiff(cacheKey, seq, { lines: [], unavailable: unavailable ?? 'oversize' });
          return;
        }
        store.commitDiff(cacheKey, seq, { lines, emptyFile: before === '' && after === '' });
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
      if (gitScope === 'uncommitted' && opts?.partlyStaged) {
        const staged = await api.getFileDiff(
          sessionId,
          path,
          { root: opts?.root, scope: 'staged', originalPath: opts?.originalPath },
          { signal },
        ).catch(() => null);
        if (signal.aborted) return;
        if (staged) stagedLines = parseDiff(staged.diff);
      }
      store.commitDiff(cacheKey, seq, {
        lines,
        binary: result.binary,
        truncated: result.truncated,
        emptyFile,
        stagedLines,
        contextLines: opts?.contextLines,
      });
    } catch (error) {
      if (isAbort(error) || signal.aborted) return;
      if (isDaemonApiError(error) && error.code === FS_PATH_NOT_FOUND_CODE) {
        store.commitDiff(cacheKey, seq, { lines: [], unavailable: 'missing' });
        return;
      }
      logWarn('[useChanges] loadChangeDiff failed for', path, error);
      store.failDiff(cacheKey, seq, errorMessage(error));
    }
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

  function refreshChanges(sessionId: string, opts?: { root?: string }): Promise<void> {
    return loadChanges(sessionId, { root: opts?.root, refresh: true });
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
    store.$resetSession(sessionId);
  }

  return {
    effectiveBaseRef,
    changeFilesOf,
    loadChanges,
    loadChangeDiff,
    selectScope,
    refreshChanges,
    disposeSession,
  };
}
