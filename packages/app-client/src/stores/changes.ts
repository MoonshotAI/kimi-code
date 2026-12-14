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
}

export interface ChangesViewState {
  scope: ChangesPanelScope;
  commitSha: string | null;
  baseRef: string | null;
  turnNumber: number | null;
  status: GitStatusEntry | null;
  revision: GitRevisionChanges | null;
  turnChanges: readonly TurnFileHistoryChange[] | 'unrecorded' | null;
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  collapsedPaths: Record<string, true>;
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
    status: null,
    revision: null,
    turnChanges: null,
    loading: false,
    refreshing: false,
    error: null,
    collapsedPaths: {},
    expandedContextByPath: {},
  };
}

export function changesViewKey(sessionId: string, root?: string): string {
  return `${sessionId}\0${root ?? ''}`;
}

export function changesScopeToken(view: Pick<ChangesViewState, 'scope' | 'commitSha' | 'baseRef' | 'turnNumber' | 'status'>): string {
  switch (view.scope) {
    case 'commit':
      return `commit:${view.commitSha ?? ''}`;
    case 'branch':
      return `branch:${view.baseRef ?? view.status?.defaultBranch ?? ''}:${view.status?.head ?? ''}`;
    case 'turn':
      return `turn:${view.turnNumber ?? ''}`;
    case 'staged':
    case 'uncommitted':
    case 'unstaged':
      return view.scope;
  }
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
  const prefs = ref<ChangesDisplayPrefs>(loadPrefs());
  const viewSeqs = new Map<string, number>();
  const diffSeqs = new Map<string, number>();
  const collapsedInitialized = new Set<string>();

  function viewOf(key: string): ChangesViewState {
    let view = views.value[key];
    if (view === undefined) {
      view = createViewState();
      views.value[key] = view;
    }
    return view;
  }

  function peekView(key: string): ChangesViewState | undefined {
    return views.value[key];
  }

  function nextViewSeq(key: string): number {
    const next = (viewSeqs.get(key) ?? 0) + 1;
    viewSeqs.set(key, next);
    return next;
  }

  function isViewSeqCurrent(key: string, seq: number): boolean {
    return viewSeqs.get(key) === seq;
  }

  function setScope(
    key: string,
    scope: ChangesPanelScope,
    opts?: { commitSha?: string | null; baseRef?: string | null; turnNumber?: number | null },
  ): ChangesViewState {
    const view = viewOf(key);
    const changed =
      view.scope !== scope ||
      (opts?.commitSha !== undefined && opts.commitSha !== view.commitSha) ||
      (opts?.baseRef !== undefined && opts.baseRef !== view.baseRef) ||
      (opts?.turnNumber !== undefined && opts.turnNumber !== view.turnNumber);
    view.scope = scope;
    if (opts?.commitSha !== undefined) view.commitSha = opts.commitSha;
    if (opts?.baseRef !== undefined) view.baseRef = opts.baseRef;
    if (opts?.turnNumber !== undefined) view.turnNumber = opts.turnNumber;
    if (changed) {
      view.error = null;
      if (scope !== 'commit' && scope !== 'branch') view.revision = null;
      if (scope === 'commit' || scope === 'branch') view.loading = true;
      if (scope === 'turn') view.loading = true;
    }
    return view;
  }

  function beginViewLoad(key: string, preserve: boolean): number {
    const seq = nextViewSeq(key);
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
    const token = `${key}\0${changesScopeToken(viewOf(key))}`;
    if (collapsedInitialized.has(token)) return;
    collapsedInitialized.add(token);
    if (paths.length === 0) return;
    const view = viewOf(key);
    const collapseAll = paths.length > LARGE_SCOPE_FILE_COUNT;
    const next: Record<string, true> = {};
    for (const path of paths) {
      if (collapseAll || isGeneratedChangePath(path)) next[path] = true;
    }
    view.collapsedPaths = next;
  }

  function isFileCollapsed(key: string, path: string): boolean {
    return views.value[key]?.collapsedPaths[path] === true;
  }

  function setFileCollapsed(key: string, path: string, collapsed: boolean): void {
    const view = viewOf(key);
    const next = { ...view.collapsedPaths };
    if (collapsed) next[path] = true;
    else delete next[path];
    view.collapsedPaths = next;
  }

  function setAllCollapsed(key: string, paths: readonly string[], collapsed: boolean): void {
    const view = viewOf(key);
    if (!collapsed) {
      view.collapsedPaths = {};
      return;
    }
    const next: Record<string, true> = {};
    for (const path of paths) next[path] = true;
    view.collapsedPaths = next;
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

  function beginDiffLoad(cacheKey: string, preserve: boolean): number {
    const seq = (diffSeqs.get(cacheKey) ?? 0) + 1;
    diffSeqs.set(cacheKey, seq);
    const existing = diffs.value[cacheKey];
    if (preserve && existing !== undefined && !existing.error) {
      diffs.value[cacheKey] = { ...existing, loading: true, error: undefined };
    } else {
      diffs.value[cacheKey] = { lines: [], loading: true };
    }
    return seq;
  }

  function commitDiff(cacheKey: string, seq: number, state: Omit<ChangesFileDiffState, 'loading'>): void {
    if (diffSeqs.get(cacheKey) !== seq) return;
    diffs.value[cacheKey] = { ...state, loading: false };
  }

  function failDiff(cacheKey: string, seq: number, message: string): void {
    if (diffSeqs.get(cacheKey) !== seq) return;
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
    for (const key of diffSeqs.keys()) {
      if (matches(key)) diffSeqs.delete(key);
    }
  }

  function invalidateDiffs(viewKey: string): void {
    const prefix = `${viewKey}\0`;
    clearDiffsMatching((key) => key.startsWith(prefix));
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
    clearDiffsMatching((key) => key.startsWith(prefix));
    for (const token of collapsedInitialized) {
      if (token.startsWith(prefix)) collapsedInitialized.delete(token);
    }
  }

  function $reset(): void {
    views.value = {};
    diffs.value = {};
    viewSeqs.clear();
    diffSeqs.clear();
    collapsedInitialized.clear();
  }

  return {
    views,
    diffs,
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
    beginDiffLoad,
    commitDiff,
    failDiff,
    invalidateDiffs,
    updatePrefs,
    $resetSession,
    $reset,
  };
});

export function changesStore() {
  return useChangesStore(clientPinia);
}
