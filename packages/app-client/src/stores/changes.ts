import { ref } from 'vue';
import { defineStore } from 'pinia';
import type {
  GitChangeScope,
  GitRevisionChanges,
  GitStatusEntry,
  TurnFileHistoryChange,
} from '@moonshot-ai/app-core/api';
import type { DiffViewLine } from '@moonshot-ai/app-core/client/types';
import { clientPinia } from './pinia';

export type ChangesPanelScope = 'turn' | GitChangeScope;
export type ChangesDiffLayout = 'unified' | 'split';
export type TurnDiffUnavailable = 'binary' | 'oversize' | 'missing' | 'timeout';

export interface ChangesFileDiffState {
  lines: DiffViewLine[];
  loading: boolean;
  binary?: boolean;
  truncated?: boolean;
  emptyFile?: boolean;
  unavailable?: TurnDiffUnavailable;
  error?: string;
  stagedLines?: DiffViewLine[];
  contextLines?: number;
  hash?: string;
}

export type ChangesDiffLoadMode = 'silent' | 'preserve' | 'reset';

export interface ChangesViewState {
  scope: ChangesPanelScope;
  commitSha: string | null;
  baseRef: string | null;
  turnNumber: number | null;
  turnNumbers: readonly number[];
  status: GitStatusEntry | null;
  revision: GitRevisionChanges | null;
  turnChanges: readonly TurnFileHistoryChange[] | 'unrecorded' | null;
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  statusVersion: number;
  expandedContextByPath: Record<string, number>;
}

export interface ChangesDisplayPrefs {
  layout: ChangesDiffLayout;
  wrap: boolean;
  wordHighlight: boolean;
  hideWhitespace: boolean;
  groupByFolder: boolean;
  testsLast: boolean;
  showTree: boolean;
}

const PREFS_STORAGE_KEY = 'kimi.changes-panel.prefs.v1';
const LARGE_SCOPE_FILE_COUNT = 60;

function defaultPrefs(): ChangesDisplayPrefs {
  return {
    layout: 'unified',
    wrap: false,
    wordHighlight: true,
    hideWhitespace: false,
    groupByFolder: false,
    testsLast: true,
    showTree: true,
  };
}

function loadPrefs(): ChangesDisplayPrefs {
  const defaults = defaultPrefs();
  try {
    const raw = globalThis.localStorage?.getItem(PREFS_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return defaults;
    const record = parsed as Record<string, unknown>;
    return {
      layout: record['layout'] === 'split' ? 'split' : 'unified',
      wrap: typeof record['wrap'] === 'boolean' ? record['wrap'] : defaults.wrap,
      wordHighlight: typeof record['wordHighlight'] === 'boolean' ? record['wordHighlight'] : defaults.wordHighlight,
      hideWhitespace: typeof record['hideWhitespace'] === 'boolean' ? record['hideWhitespace'] : defaults.hideWhitespace,
      groupByFolder: typeof record['groupByFolder'] === 'boolean' ? record['groupByFolder'] : defaults.groupByFolder,
      testsLast: typeof record['testsLast'] === 'boolean' ? record['testsLast'] : defaults.testsLast,
      showTree: typeof record['showTree'] === 'boolean' ? record['showTree'] : defaults.showTree,
    };
  } catch {
    return defaults;
  }
}

function savePrefs(prefs: ChangesDisplayPrefs): void {
  try {
    globalThis.localStorage?.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
  }
}

function createViewState(): ChangesViewState {
  return {
    scope: 'uncommitted',
    commitSha: null,
    baseRef: null,
    turnNumber: null,
    turnNumbers: [],
    status: null,
    revision: null,
    turnChanges: null,
    loading: false,
    refreshing: false,
    error: null,
    statusVersion: 0,
    expandedContextByPath: {},
  };
}

export function changesViewKey(sessionId: string, root?: string): string {
  return `${sessionId}\0${root ?? ''}`;
}

type ScopeIdentity = Pick<ChangesViewState, 'scope' | 'commitSha' | 'baseRef' | 'turnNumber' | 'turnNumbers' | 'status'>;

export function changesScopeId(view: ScopeIdentity): string {
  switch (view.scope) {
    case 'commit':
      return `commit:${view.commitSha ?? ''}`;
    case 'branch':
      return `branch:${view.baseRef ?? view.status?.defaultBranch ?? ''}`;
    case 'turn':
      return `turn:${view.turnNumbers.length > 0 ? view.turnNumbers.join(',') : view.turnNumber ?? ''}`;
    case 'staged':
    case 'uncommitted':
    case 'unstaged':
      return view.scope;
  }
}

export function changesScopeToken(view: ScopeIdentity): string {
  return changesScopeId(view);
}

function hasShownDiff(state: ChangesFileDiffState | undefined): state is ChangesFileDiffState {
  return state !== undefined && (!state.loading || state.lines.length > 0 || state.unavailable !== undefined);
}

function viewKeyOfDiffKey(cacheKey: string): string {
  const parts = cacheKey.split('\0');
  return `${parts[0] ?? ''}\0${parts[1] ?? ''}`;
}

function pathOfDiffKey(cacheKey: string): string {
  return cacheKey.split('\0').slice(3).join('\0');
}

export function fileStageState(file: { indexStatus: string; worktreeStatus: string }): 'all' | 'part' | 'none' {
  const staged = file.indexStatus !== 'unchanged' && file.indexStatus !== 'untracked';
  const unstaged = file.worktreeStatus !== 'unchanged';
  if (staged && unstaged) return 'part';
  if (staged) return 'all';
  return 'none';
}

export function isGeneratedChangePath(path: string): boolean {
  const name = path.split('/').pop() ?? path;
  return (
    name === 'pnpm-lock.yaml' ||
    name === 'package-lock.json' ||
    name === 'yarn.lock' ||
    name === 'bun.lockb' ||
    name === 'Cargo.lock' ||
    name === 'poetry.lock' ||
    name === 'composer.lock' ||
    name === 'Podfile.lock' ||
    name.endsWith('.min.js') ||
    name.endsWith('.min.css') ||
    name.endsWith('.snap') ||
    /(^|\/)(dist|build|out|generated|__generated__)\//.test(path)
  );
}

export const useChangesStore = defineStore('kimi.changes', () => {
  const views = ref<Record<string, ChangesViewState>>({});
  const diffs = ref<Record<string, ChangesFileDiffState>>({});
  const collapsedByScope = ref<Record<string, Record<string, true>>>({});
  const prefs = ref<ChangesDisplayPrefs>(loadPrefs());
  let generation = 0;
  const viewSeqs = new Map<string, number>();
  const diffSeqs = new Map<string, number>();
  const diffLoadedSeqs = new Map<string, number>();
  const staleSeqs = new Map<string, number>();
  const shownDiffKeys = new Map<string, string>();

  function viewOf(key: string): ChangesViewState {
    if (views.value[key] === undefined) {
      views.value[key] = createViewState();
    }
    return views.value[key]!;
  }

  function peekView(key: string): ChangesViewState | undefined {
    return views.value[key];
  }

  function isViewSeqCurrent(key: string, seq: number): boolean {
    return viewSeqs.get(key) === seq;
  }

  function collapseToken(key: string): string {
    return `${key}\0${changesScopeId(viewOf(key))}`;
  }

  function setScope(
    key: string,
    scope: ChangesPanelScope,
    opts?: { commitSha?: string | null; baseRef?: string | null; turnNumber?: number | null; turnNumbers?: readonly number[] },
  ): ChangesViewState {
    const view = viewOf(key);
    const nextTurns = opts?.turnNumbers;
    const changed =
      view.scope !== scope ||
      (opts?.commitSha !== undefined && opts.commitSha !== view.commitSha) ||
      (opts?.baseRef !== undefined && opts.baseRef !== view.baseRef) ||
      (opts?.turnNumber !== undefined && opts.turnNumber !== view.turnNumber) ||
      (nextTurns !== undefined && nextTurns.join(',') !== view.turnNumbers.join(','));
    view.scope = scope;
    if (opts?.commitSha !== undefined) view.commitSha = opts.commitSha;
    if (opts?.baseRef !== undefined) view.baseRef = opts.baseRef;
    if (opts?.turnNumber !== undefined) view.turnNumber = opts.turnNumber;
    if (nextTurns !== undefined) view.turnNumbers = nextTurns;
    if (changed) {
      view.error = null;
      if (scope !== 'commit' && scope !== 'branch') view.revision = null;
      if (scope === 'commit' || scope === 'branch' || scope === 'turn') view.loading = true;
    }
    return view;
  }

  function beginViewLoad(key: string, preserve: boolean): number {
    const seq = ++generation;
    viewSeqs.set(key, seq);
    const view = viewOf(key);
    if (preserve && view.status !== null) view.refreshing = true;
    else view.loading = true;
    view.error = null;
    return seq;
  }

  function commitStatus(
    key: string,
    seq: number,
    status: GitStatusEntry,
    revision: GitRevisionChanges | null,
  ): void {
    if (!isViewSeqCurrent(key, seq)) return;
    const view = viewOf(key);
    view.status = status;
    view.revision = revision;
    view.statusVersion += 1;
    view.loading = false;
    view.refreshing = false;
    view.error = null;
  }

  function commitTurnChanges(
    key: string,
    seq: number,
    changes: readonly TurnFileHistoryChange[] | 'unrecorded',
  ): void {
    if (!isViewSeqCurrent(key, seq)) return;
    const view = viewOf(key);
    view.turnChanges = changes;
    view.statusVersion += 1;
    view.loading = false;
    view.refreshing = false;
    view.error = null;
  }

  function failViewLoad(key: string, seq: number, message: string): void {
    if (!isViewSeqCurrent(key, seq)) return;
    const view = viewOf(key);
    view.loading = false;
    view.refreshing = false;
    view.error = message;
  }

  function applyDefaultCollapse(key: string, paths: readonly string[]): void {
    const token = collapseToken(key);
    if (collapsedByScope.value[token] !== undefined) return;
    const next: Record<string, true> = {};
    if (paths.length > 0) {
      const collapseAll = paths.length > LARGE_SCOPE_FILE_COUNT;
      for (const path of paths) {
        if (collapseAll || isGeneratedChangePath(path)) next[path] = true;
      }
    }
    collapsedByScope.value = { ...collapsedByScope.value, [token]: next };
  }

  function isFileCollapsed(key: string, path: string): boolean {
    return collapsedByScope.value[collapseToken(key)]?.[path] === true;
  }

  function setFileCollapsed(key: string, path: string, collapsed: boolean): void {
    const token = collapseToken(key);
    const next = { ...collapsedByScope.value[token] };
    if (collapsed) next[path] = true;
    else delete next[path];
    collapsedByScope.value = { ...collapsedByScope.value, [token]: next };
  }

  function setAllCollapsed(key: string, paths: readonly string[], collapsed: boolean): void {
    const token = collapseToken(key);
    const next: Record<string, true> = {};
    if (collapsed) {
      for (const path of paths) next[path] = true;
    }
    collapsedByScope.value = { ...collapsedByScope.value, [token]: next };
  }

  function setExpandedContext(key: string, path: string, contextLines: number): void {
    const view = viewOf(key);
    view.expandedContextByPath = { ...view.expandedContextByPath, [path]: contextLines };
    setFileCollapsed(key, path, false);
  }

  function diffCacheKey(viewKey: string, scopeToken: string, path: string): string {
    return `${viewKey}\0${scopeToken}\0${path}`;
  }

  function diffOf(cacheKey: string): ChangesFileDiffState | undefined {
    return diffs.value[cacheKey];
  }

  function displayDiffOf(cacheKey: string): ChangesFileDiffState | undefined {
    const current = diffs.value[cacheKey];
    if (hasShownDiff(current)) return current;
    const shownKey = shownDiffKeys.get(`${viewKeyOfDiffKey(cacheKey)}\0${pathOfDiffKey(cacheKey)}`);
    const shown = shownKey === undefined ? undefined : diffs.value[shownKey];
    return hasShownDiff(shown) && !shown.loading && !shown.error ? shown : current;
  }

  function markDiffsStale(viewKey: string): void {
    staleSeqs.set(viewKey, ++generation);
  }

  function isDiffStale(cacheKey: string): boolean {
    return (diffLoadedSeqs.get(cacheKey) ?? 0) < (staleSeqs.get(viewKeyOfDiffKey(cacheKey)) ?? 0);
  }

  function isDiffSeqFresh(cacheKey: string, seq: number): boolean {
    return seq > (staleSeqs.get(viewKeyOfDiffKey(cacheKey)) ?? 0);
  }

  function beginDiffLoad(cacheKey: string, mode: ChangesDiffLoadMode): number {
    const seq = ++generation;
    diffSeqs.set(cacheKey, seq);
    if (mode === 'silent') return seq;
    const existing = diffs.value[cacheKey];
    if (mode === 'preserve' && existing !== undefined && !existing.error) {
      diffs.value[cacheKey] = { ...existing, loading: true, error: undefined };
    } else {
      diffs.value[cacheKey] = { lines: [], loading: true };
    }
    return seq;
  }

  function commitDiff(cacheKey: string, seq: number, state: Omit<ChangesFileDiffState, 'loading'>): void {
    if (diffSeqs.get(cacheKey) !== seq) return;
    diffLoadedSeqs.set(cacheKey, seq);
    shownDiffKeys.set(`${viewKeyOfDiffKey(cacheKey)}\0${pathOfDiffKey(cacheKey)}`, cacheKey);
    const existing = diffs.value[cacheKey];
    if (
      existing !== undefined &&
      !existing.loading &&
      !existing.error &&
      state.hash !== undefined &&
      existing.hash === state.hash
    ) {
      return;
    }
    diffs.value[cacheKey] = { ...state, loading: false };
  }

  function failDiff(cacheKey: string, seq: number, message: string): void {
    if (diffSeqs.get(cacheKey) !== seq) return;
    diffLoadedSeqs.set(cacheKey, seq);
    const existing = diffs.value[cacheKey];
    diffs.value[cacheKey] = {
      lines: existing?.lines ?? [],
      loading: false,
      error: message,
    };
  }

  function clearDiffsMatching(matches: (key: string) => boolean): void {
    for (const key of Object.keys(diffs.value)) {
      if (matches(key)) delete diffs.value[key];
    }
  }

  function updatePrefs(patch: Partial<ChangesDisplayPrefs>): void {
    prefs.value = { ...prefs.value, ...patch };
    savePrefs(prefs.value);
  }

  function $resetSession(sessionId: string): void {
    const prefix = `${sessionId}\0`;
    for (const key of Object.keys(views.value)) {
      if (key === sessionId || key.startsWith(prefix)) delete views.value[key];
    }
    for (const key of viewSeqs.keys()) {
      if (key === sessionId || key.startsWith(prefix)) viewSeqs.delete(key);
    }
    for (const map of [diffSeqs, diffLoadedSeqs, staleSeqs, shownDiffKeys]) {
      for (const key of map.keys()) {
        if (key.startsWith(prefix)) map.delete(key);
      }
    }
    for (const key of Object.keys(collapsedByScope.value)) {
      if (key.startsWith(prefix)) delete collapsedByScope.value[key];
    }
    clearDiffsMatching((key) => key.startsWith(prefix));
  }

  function $reset(): void {
    views.value = {};
    diffs.value = {};
    collapsedByScope.value = {};
    viewSeqs.clear();
    diffSeqs.clear();
    diffLoadedSeqs.clear();
    staleSeqs.clear();
    shownDiffKeys.clear();
  }

  return {
    views,
    diffs,
    collapsedByScope,
    prefs,
    viewOf,
    peekView,
    isViewSeqCurrent,
    setScope,
    beginViewLoad,
    commitStatus,
    commitTurnChanges,
    failViewLoad,
    applyDefaultCollapse,
    isFileCollapsed,
    setFileCollapsed,
    setAllCollapsed,
    setExpandedContext,
    diffCacheKey,
    diffOf,
    displayDiffOf,
    markDiffsStale,
    isDiffStale,
    isDiffSeqFresh,
    beginDiffLoad,
    commitDiff,
    failDiff,
    updatePrefs,
    $resetSession,
    $reset,
  };
});

export function changesStore() {
  return useChangesStore(clientPinia);
}
