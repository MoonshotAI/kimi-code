import {
  isDaemonApiError,
  isGitMissingError,
  type GitChangeScope,
  type GitFileChange,
  type GitFileStatusCode,
  type GitLineStats,
  type GitRevisionChanges,
  type GitStatusEntry,
  type KimiWebApi,
  type ReadRequestOptions,
  type TurnFileHistoryChange,
} from '../../core/api';
import { buildWholeFileDiffLines, parseDiff } from '../../core/client';
import { logWarn, pathRelativeTo, resolveLocalPath } from '../../core/lib';
import { getClientApi } from '../client/api';
import {
  changesScopeId,
  changesStore,
  changesViewKey,
  changesViewTarget,
  fileStageState,
  isGeneratedChangePath,
  lacksChangeDetails,
  shownChangesScope,
  type ChangesPanelScope,
  type ChangesViewState,
  type TurnDiffUnavailable,
} from '../stores/changes';

const FS_PATH_NOT_FOUND_CODE = 40409;

export type BaseCheck = 'found' | 'missing' | 'failed';

const viewLoads = new Map<string, { controller: AbortController; background: boolean }>();
const diffControllers = new Map<string, AbortController>();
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

function isUnknownCommit(error: unknown): boolean {
  return isDaemonApiError(error) && error.code === FS_PATH_NOT_FOUND_CODE && error.message.startsWith('unknown commit');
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

function isUntracked(file: GitFileChange): boolean {
  return file.worktreeStatus === 'untracked' && file.indexStatus === 'unchanged';
}

function statsOf(
  scope: ChangesPanelScope,
  file: GitFileChange,
): { additions: number | null; deletions: number | null; binary?: boolean } {
  let stats: GitLineStats | undefined;
  if (scope === 'staged' || scope === 'commit' || scope === 'branch') {
    stats = file.stagedStats ?? file.uncommittedStats ?? (isUntracked(file) ? file.unstagedStats : undefined);
  } else if (scope === 'unstaged') {
    stats = file.unstagedStats;
  } else if (isUntracked(file)) {
    stats = file.unstagedStats;
  } else {
    stats = file.uncommittedStats;
  }
  if (stats === undefined) {
    const recreated = file.indexStatus === 'deleted' && file.worktreeStatus === 'untracked';
    const hasDetailed = !recreated && (file.stagedStats !== undefined || file.unstagedStats !== undefined);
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
  } else if (scope === 'unstaged' || (scope === 'branch' && isUntracked(file))) {
    status = statusFromCode(file.worktreeStatus);
  } else if (scope === 'staged' || scope === 'commit' || scope === 'branch') {
    status = statusFromCode(file.indexStatus);
  } else if (file.indexStatus === 'deleted' && file.worktreeStatus === 'untracked') {
    status = 'modified';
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

export interface ChangesTarget {
  root?: string;
  agentId?: string;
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
    const scope = shownChangesScope(view);
    const { root } = changesViewTarget(key);
    if (scope === 'turn') {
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
    if (scope === 'commit' || scope === 'branch') {
      const revision: GitRevisionChanges | null = view.revision;
      if (!revision) return [];
      return revision.files.flatMap((file) => {
        const item = summarizeGitFile(file, scope);
        return item === null ? [] : [item];
      });
    }
    const status = view.status;
    if (!status) return [];
    if (Array.isArray(status.files)) {
      return status.files.flatMap((file) => {
        const item = summarizeGitFile(file, scope);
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

  function fetchTurnChanges(
    api: KimiWebApi,
    sessionId: string,
    view: Pick<ChangesViewState, 'turnNumber' | 'turnNumbers'>,
    agentId: string | undefined,
    signal?: AbortSignal,
  ): Promise<TurnFileHistoryChange[]> {
    const segments = view.turnNumbers.length > 0 ? view.turnNumbers : view.turnNumber === null ? [] : [view.turnNumber];
    return Promise.all(
      segments.map(async (seg) => {
        const result = await api.getTurnFileChanges(sessionId, seg, { signal, agentId });
        return result === 'unrecorded' ? [] : result.map((change) => ({ ...change, daemonTurnId: seg }));
      }),
    ).then((results) => results.flat());
  }

  async function fetchRevision(
    api: KimiWebApi,
    sessionId: string,
    target: ChangesTarget,
    revision: { scope: 'commit'; ref: string | null } | { scope: 'branch'; base: string | undefined },
    options?: ReadRequestOptions,
  ): Promise<GitRevisionChanges | null> {
    const wanted = revision.scope === 'commit'
      ? revision.ref ? { scope: revision.scope, ref: revision.ref } : null
      : revision.base ? { scope: revision.scope, base: revision.base } : null;
    if (wanted === null) return null;
    const res = await api.getGitStatus(sessionId, { root: target.root, agentId: target.agentId, includePullRequest: false, revision: wanted }, options);
    return res.revision ?? null;
  }

  async function loadChanges(
    sessionId: string,
    opts?: ChangesTarget & { refresh?: boolean; turnNumber?: number; background?: boolean },
  ): Promise<boolean> {
    const root = opts?.root;
    const agentId = opts?.agentId;
    const key = changesViewKey(sessionId, root, agentId);
    if (opts?.turnNumber !== undefined && store.viewOf(key).turnNumber !== opts.turnNumber) {
      store.setScope(key, store.viewOf(key).scope, { turnNumber: opts.turnNumber });
    }
    const view = store.viewOf(key);
    let scope = shownChangesScope(view);
    let commitSha = view.commitSha;
    const seq = store.beginViewLoad(key, opts?.refresh === true);
    const previous = viewLoads.get(key);
    previous?.controller.abort();
    const controller = new AbortController();
    const background = opts?.background === true && previous?.background !== false;
    viewLoads.set(key, { controller, background });
    const signal = controller.signal;
    const statusOptions = { signal, background };
    let errorSource: 'status' | 'content' = scope === 'turn' ? 'content' : 'status';

    try {
      const api = getClientApi();
      const statusPromise = api.getGitStatus(
        sessionId,
        {
          root,
          agentId,
          includePullRequest: scope !== 'commit' && scope !== 'branch' && scope !== 'turn',
          includeUntracked: true,
          includeFileDetails: true,
          includeRepoOperation: true,
          commitLimit: 50,
          includeRefs: true,
        },
        statusOptions,
      );

      if (scope === 'turn') {
        let statusError: string | null = null;
        const [status, turnChanges] = await Promise.all([
          statusPromise.catch((error: unknown) => {
            statusError = errorMessage(error);
            return null;
          }),
          fetchTurnChanges(api, sessionId, view, agentId, signal),
        ]);
        if (signal.aborted || !store.isViewSeqCurrent(key, seq)) return false;
        const hadStatus = store.viewOf(key).status !== null;
        if (status) store.viewOf(key).status = status;
        const staleError = status ? status.statsError ?? null : hadStatus ? statusError : null;
        store.commitTurnChanges(key, seq, turnChanges, staleError);
        store.applyDefaultCollapse(key, changeFilesOf(key).map((f) => f.path));
        return staleError === null;
      }

      const status = await statusPromise;
      errorSource = 'content';
      if (signal.aborted || !store.isViewSeqCurrent(key, seq)) return false;
      scope = shownChangesScope({ scope: view.scope, status });
      if (scope === 'commit' && !commitSha && status.commits && status.commits.length > 0) {
        commitSha = status.commits[0]!.sha;
        store.viewOf(key).commitSha = commitSha;
      }

      let revision: GitRevisionChanges | null = null;
      let missingBase: string | null = null;
      if (scope === 'commit') revision = await fetchRevision(api, sessionId, { root, agentId }, { scope, ref: commitSha }, statusOptions);
      else if (scope === 'branch') {
        const base = view.baseRef ?? status.defaultBranch;
        try {
          revision = await fetchRevision(api, sessionId, { root, agentId }, { scope, base }, statusOptions);
        } catch (error) {
          if (base === undefined || !isUnknownCommit(error)) throw error;
          missingBase = base;
        }
      }
      if (signal.aborted || !store.isViewSeqCurrent(key, seq)) return false;
      store.commitStatus(key, seq, status, revision, missingBase);
      if (missingBase !== null) return false;
      store.applyDefaultCollapse(key, changeFilesOf(key).map((f) => f.path));
      return status.statsError === undefined;
    } catch (error) {
      if (isAbort(error) || signal.aborted || !store.isViewSeqCurrent(key, seq)) return false;
      logWarn('[useChanges] loadChanges failed', error);
      store.failViewLoad(key, seq, errorMessage(error), errorSource, isGitMissingError(error));
      return false;
    } finally {
      if (viewLoads.get(key)?.controller === controller) viewLoads.delete(key);
    }
  }

  async function loadChangeDiff(
    sessionId: string,
    path: string,
    opts?: ChangesTarget & {
      cwd?: string;
      sourcePath?: string;
      originalPath?: string;
      turnNumber?: number;
      binary?: boolean;
      oversize?: boolean;
      contextLines?: number;
      force?: boolean;
      partlyStaged?: boolean;
    },
  ): Promise<void> {
    const key = changesViewKey(sessionId, opts?.root, opts?.agentId);
    const view = store.viewOf(key);
    const scope = shownChangesScope(view);
    const commitSha = view.commitSha;
    const baseRef = effectiveBaseRef(key);
    const statusVersion = view.statusVersion;
    const turnNumber = opts?.turnNumber ?? (view.turnNumbers.length === 1 ? view.turnNumbers[0]! : view.turnNumber);
    const cacheKey = store.diffCacheKey(key, changesScopeId(view), path);
    const existing = store.diffOf(cacheKey);
    if (
      !opts?.force &&
      existing !== undefined &&
      existing.fetchedVersion === statusVersion &&
      !existing.loading &&
      !existing.refreshing &&
      !existing.error &&
      (opts?.contextLines === undefined || existing.contextLines === opts.contextLines)
    ) {
      return;
    }

    const seq = store.beginDiffLoad(cacheKey);
    const finishDiff = (state: Parameters<typeof store.commitDiff>[2]): void => {
      store.commitDiff(cacheKey, seq, { ...state, fetchedVersion: statusVersion });
    };
    diffControllers.get(cacheKey)?.abort();
    const controller = new AbortController();
    diffControllers.set(cacheKey, controller);
    const signal = controller.signal;

    try {
      const api = getClientApi();
      if (scope === 'turn') {
        if (opts?.binary) {
          if (!signal.aborted) finishDiff({ lines: [], binary: true, unavailable: 'binary' });
          return;
        }
        if (opts?.oversize) {
          if (!signal.aborted) finishDiff({ lines: [], unavailable: 'oversize' });
          return;
        }
        if (turnNumber === null || turnNumber === undefined) {
          if (!signal.aborted) finishDiff({ lines: [], unavailable: 'missing' });
          return;
        }
        const readPath = opts?.sourcePath ?? path;
        const [start, end] = await Promise.all([
          api.getTurnFileContent(sessionId, turnNumber, readPath, 'start', opts?.agentId),
          api.getTurnFileContent(sessionId, turnNumber, readPath, 'end', opts?.agentId),
        ]);
        if (signal.aborted) return;
        if (!start || !end) {
          finishDiff({ lines: [], unavailable: 'missing' });
          return;
        }
        if (start.binary || end.binary) {
          finishDiff({ lines: [], binary: true, unavailable: 'binary' });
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
          finishDiff({ lines: [], unavailable: unavailable ?? 'oversize' });
          return;
        }
        finishDiff({ lines, emptyFile: before === '' && after === '' });
        return;
      }

      if (lacksChangeDetails(view.status) && path.endsWith('/')) {
        finishDiff({ lines: [], unavailable: 'missing' });
        return;
      }

      const gitScope: GitChangeScope = scope;
      const result = await api.getFileDiff(
        sessionId,
        path,
        {
          root: opts?.root,
          agentId: opts?.agentId,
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
      let stagingPatches;
      if (gitScope === 'uncommitted' && opts?.partlyStaged) {
        const [staged, unstaged] = await Promise.all(
          (['staged', 'unstaged'] as const).map((side) =>
            api.getFileDiff(
              sessionId,
              path,
              { root: opts.root, agentId: opts.agentId, scope: side, contextLines: 0, originalPath: opts.originalPath },
              { signal },
            ).catch(() => null),
          ),
        );
        if (signal.aborted) return;
        if (staged && unstaged && !staged.truncated && !unstaged.truncated) {
          stagingPatches = { staged: parseDiff(staged.diff), unstaged: parseDiff(unstaged.diff) };
        }
      }
      finishDiff({
        lines,
        binary: result.binary,
        truncated: result.truncated,
        emptyFile,
        stagingPatches,
        contextLines: opts?.contextLines,
      });
    } catch (error) {
      if (isAbort(error) || signal.aborted) return;
      if (scope === 'branch' && isUnknownCommit(error)) {
        store.failDiff(cacheKey, seq, errorMessage(error));
        void loadChanges(sessionId, { root: opts?.root, agentId: opts?.agentId, background: true });
        return;
      }
      if (isDaemonApiError(error) && error.code === FS_PATH_NOT_FOUND_CODE) {
        finishDiff({ lines: [], unavailable: 'missing' });
        return;
      }
      logWarn('[useChanges] loadChangeDiff failed for', path, error);
      store.failDiff(cacheKey, seq, errorMessage(error));
    }
  }

  async function selectScope(
    sessionId: string,
    scope: ChangesPanelScope,
    opts?: ChangesTarget & { commitSha?: string | null; baseRef?: string | null; turnNumber?: number | null },
  ): Promise<void> {
    const key = changesViewKey(sessionId, opts?.root, opts?.agentId);
    store.setScope(key, scope, opts);
    if (scope === 'commit' && !(opts?.commitSha ?? store.viewOf(key).commitSha)) {
      const commits = store.viewOf(key).status?.commits;
      if (commits && commits.length > 0) store.setScope(key, scope, { commitSha: commits[0]!.sha });
    }
    await loadChanges(sessionId, { root: opts?.root, agentId: opts?.agentId });
  }

  async function checkBase(sessionId: string, ref: string, opts?: ChangesTarget): Promise<BaseCheck> {
    try {
      await fetchRevision(getClientApi(), sessionId, opts ?? {}, { scope: 'commit', ref });
      return 'found';
    } catch (error) {
      if (isUnknownCommit(error)) return 'missing';
      logWarn('[useChanges] checkBase failed', error);
      return 'failed';
    }
  }

  function refreshChanges(sessionId: string, opts?: ChangesTarget): Promise<boolean> {
    return loadChanges(sessionId, { root: opts?.root, agentId: opts?.agentId, refresh: true });
  }

  async function probeChanges(sessionId: string, opts?: ChangesTarget): Promise<boolean> {
    const root = opts?.root;
    const agentId = opts?.agentId;
    const key = changesViewKey(sessionId, root, agentId);
    const idle = (): GitStatusEntry | null => {
      const view = store.peekView(key);
      return view?.status && !view.loading && !view.refreshing ? view.status : null;
    };
    if (idle() === null) return false;
    let status: GitStatusEntry;
    try {
      status = await getClientApi().getGitStatus(sessionId, {
        root,
        agentId,
        includePullRequest: false,
        includeUntracked: true,
        includeFileDetails: true,
      });
    } catch (error) {
      if (idle() !== null && !isAbort(error)) store.markStale(key, errorMessage(error));
      throw error;
    }
    const shown = idle();
    if (shown === null) return false;
    if (statusSignature(status) === statusSignature(shown)) {
      if (status.statsError !== undefined) {
        store.markStale(key, status.statsError);
        return false;
      }
      const view = store.viewOf(key);
      if (view.error === null && view.staleError === null && view.missingBase === null) return false;
      if (view.missingBase !== null || (view.error !== null && view.errorSource === 'content')) {
        await fetchContent(sessionId, { root, agentId });
        if (idle() === null) return false;
      }
    }
    await loadChanges(sessionId, { root, agentId, background: true });
    return true;
  }

  async function fetchContent(sessionId: string, target: ChangesTarget): Promise<void> {
    const { root, agentId } = target;
    const key = changesViewKey(sessionId, root, agentId);
    const view = store.viewOf(key);
    const scope = shownChangesScope(view);
    const api = getClientApi();
    if (scope === 'turn') await fetchTurnChanges(api, sessionId, view, agentId);
    else if (scope === 'commit') await fetchRevision(api, sessionId, target, { scope: 'commit', ref: view.commitSha });
    else if (scope === 'branch') await fetchRevision(api, sessionId, target, { scope: 'branch', base: effectiveBaseRef(key) });
  }

  async function probeFileChanges(sessionId: string, paths: readonly string[], opts?: ChangesTarget): Promise<string[]> {
    const root = opts?.root;
    const key = changesViewKey(sessionId, root, opts?.agentId);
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
    for (const [key, { controller }] of viewLoads) {
      if (key === sessionId || key.startsWith(prefix)) {
        controller.abort();
        viewLoads.delete(key);
      }
    }
    for (const [key, controller] of diffControllers) {
      if (key.startsWith(prefix)) {
        controller.abort();
        diffControllers.delete(key);
      }
    }
    for (const map of [summaryMemo, fileEtags]) {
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
    checkBase,
    refreshChanges,
    probeChanges,
    probeFileChanges,
    disposeSession,
  };
}

export function refreshChangesForSession(sessionId: string): void {
  const store = changesStore();
  const prefix = `${sessionId}\0`;
  const targets: ChangesTarget[] = [];
  for (const key of Object.keys(store.views)) {
    if (key === sessionId || key.startsWith(prefix)) targets.push(changesViewTarget(key));
  }
  if (targets.length === 0) return;
  const { loadChanges } = useChanges();
  for (const target of targets) {
    void loadChanges(sessionId, { ...target, refresh: true, background: true });
  }
}
