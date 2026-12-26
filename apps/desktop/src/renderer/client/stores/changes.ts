import { markRaw, ref } from 'vue';
import { defineStore } from 'pinia';
import type {
  GitChangeScope,
  GitRevisionChanges,
  GitStatusEntry,
  TurnFileHistoryChange,
} from '../../core/api';
import { followOldLineRanges, type DiffLineRange } from '../../core/client';
import type { DiffViewLine } from '../../core/client/types';
import { useIsMobile } from '../composables/useIsMobile';
import { clientPinia } from './pinia';

export type ChangesPanelScope = 'turn' | GitChangeScope;
export type ChangesDiffLayout = 'auto' | 'unified' | 'split';
export type TurnDiffUnavailable = 'binary' | 'oversize' | 'missing' | 'timeout';

export interface ChangesFileDiffState {
  lines: DiffViewLine[];
  loading: boolean;
  refreshing?: boolean;
  fetchedVersion?: number;
  binary?: boolean;
  truncated?: boolean;
  emptyFile?: boolean;
  unavailable?: TurnDiffUnavailable;
  error?: string;
  stagingPatches?: { staged: DiffViewLine[]; unstaged: DiffViewLine[] };
  contextLines?: number;
}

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
  errorSource: 'status' | 'content' | null;
  gitMissing: boolean;
  staleError: string | null;
  statusVersion: number;
  missingBase: string | null;
  expandedContextByPath: Record<string, number>;
  previousDiffKeys: Record<string, string>;
}

export type ChangesCommentSide = 'old' | 'new' | 'both';

export interface ChangesCommentAnchor {
  key: string;
  path: string;
  side: ChangesCommentSide;
  covered: readonly DiffViewLine[];
  lines: readonly DiffViewLine[];
}

export interface ChangesCommentSession {
  id: number;
  shownId: number;
  caret: { focused: boolean; start: number; end: number } | null;
}

export interface ChangesScrollMark {
  selector: string;
  index: number;
  top: number;
  left: number;
}

export interface ChangesPanelState {
  currentPath: string | null;
  treeOverlayOpen: boolean;
  treeFilter: string;
  collapsedDirs: ReadonlySet<string>;
  commitExpanded: boolean;
  comment: ChangesCommentAnchor | null;
  commentDraft: string;
  commentSession: ChangesCommentSession;
  scrollMarks: readonly ChangesScrollMark[];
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

function defaultPrefs(): ChangesDisplayPrefs {
  return {
    layout: 'auto',
    wrap: useIsMobile().value,
    wordHighlight: true,
    hideWhitespace: false,
    groupByFolder: false,
    testsLast: false,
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
      layout: record['layout'] === 'split' || record['layout'] === 'auto' ? record['layout'] : record['layout'] === 'unified' ? 'unified' : defaults.layout,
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
    errorSource: null,
    gitMissing: false,
    staleError: null,
    statusVersion: 0,
    missingBase: null,
    expandedContextByPath: {},
    previousDiffKeys: {},
  };
}

function createPanelState(): ChangesPanelState {
  return {
    currentPath: null,
    treeOverlayOpen: false,
    treeFilter: '',
    collapsedDirs: new Set(),
    commitExpanded: false,
    comment: null,
    commentDraft: '',
    commentSession: markRaw({ id: 0, shownId: 0, caret: null }),
    scrollMarks: [],
  };
}

function sameLines(a: readonly DiffViewLine[], b: readonly DiffViewLine[]): boolean {
  return a.length === b.length && a.every((line, index) => {
    const other = b[index]!;
    return line.type === other.type && line.text === other.text && line.oldNo === other.oldNo && line.newNo === other.newNo;
  });
}

export function changesViewKey(sessionId: string, root?: string, agentId?: string): string {
  return agentId === undefined ? `${sessionId}\0${root ?? ''}` : `${sessionId}\0${root ?? ''}\0${agentId}`;
}

export function changesViewTarget(key: string): { root?: string; agentId?: string } {
  const [, root = '', agentId] = key.split('\0');
  return { ...(root === '' ? {} : { root }), ...(agentId === undefined ? {} : { agentId }) };
}

export function lacksChangeDetails(status: GitStatusEntry | null): boolean {
  return status !== null && status.files === undefined;
}

export function shownChangesScope(view: Pick<ChangesViewState, 'scope' | 'status'>): ChangesPanelScope {
  return view.scope !== 'turn' && lacksChangeDetails(view.status) ? 'uncommitted' : view.scope;
}

type ScopeIdentity = Pick<ChangesViewState, 'scope' | 'commitSha' | 'baseRef' | 'turnNumber' | 'turnNumbers' | 'status'>;

export function changesScopeId(view: ScopeIdentity): string {
  const scope = shownChangesScope(view);
  switch (scope) {
    case 'commit':
      return `commit:${view.commitSha ?? ''}`;
    case 'branch':
      return `branch:${view.baseRef ?? view.status?.defaultBranch ?? ''}`;
    case 'turn':
      return `turn:${view.turnNumbers.length > 0 ? view.turnNumbers.join(',') : view.turnNumber ?? ''}`;
    case 'staged':
    case 'uncommitted':
    case 'unstaged':
      return scope;
  }
}

export function changesScopeToken(view: ScopeIdentity & Pick<ChangesViewState, 'statusVersion'>): string {
  const id = changesScopeId(view);
  const scope = shownChangesScope(view);
  if (scope === 'commit' || scope === 'turn') return id;
  return `${id}:v${view.statusVersion}`;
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
  const revealedLines = ref<Record<string, readonly DiffLineRange[]>>({});
  const scrollTopByView = ref<Record<string, number>>({});
  const panelStates = ref<Record<string, ChangesPanelState>>({});
  const panelWidth = ref<number | null>(null);
  const prefs = ref<ChangesDisplayPrefs>(loadPrefs());
  let generation = 0;
  const viewSeqs = new Map<string, number>();
  const diffSeqs = new Map<string, number>();

  function viewOf(key: string): ChangesViewState {
    if (views.value[key] === undefined) {
      views.value[key] = createViewState();
    }
    return views.value[key]!;
  }

  function peekView(key: string): ChangesViewState | undefined {
    return views.value[key];
  }

  function panelStateOf(key: string): ChangesPanelState {
    panelStates.value[key] ??= createPanelState();
    return panelStates.value[key];
  }

  function isViewSeqCurrent(key: string, seq: number): boolean {
    return viewSeqs.get(key) === seq;
  }

  function collapseToken(key: string): string {
    return `${key}\0${changesScopeId(viewOf(key))}`;
  }

  function shownDiffKeys(key: string, scopeId: string): Record<string, string> {
    const shown = Object.fromEntries(Object.entries(viewOf(key).previousDiffKeys).filter(([path]) => !isFileCollapsed(key, path)));
    const prefix = diffCacheKey(key, scopeId, '');
    for (const [cacheKey, diff] of Object.entries(diffs.value)) {
      if (!cacheKey.startsWith(prefix)) continue;
      const path = cacheKey.slice(prefix.length);
      if (!isFileCollapsed(key, path) && diff.fetchedVersion !== undefined && diff.error === undefined) shown[path] = cacheKey;
    }
    return shown;
  }

  function previousDiffKeyOf(key: string, path: string): string | undefined {
    const view = viewOf(key);
    const previous = view.previousDiffKeys[path];
    const diff = diffOf(diffCacheKey(key, changesScopeId(view), path));
    return diff === undefined || (diff.loading && diff.fetchedVersion === undefined) ? previous : undefined;
  }

  function forgetPreviousDiff(cacheKey: string): string | undefined {
    const [sessionId, root, scopeId, path] = cacheKey.split('\0') as [string, string, string, string];
    const view = peekView(`${sessionId}\0${root}`);
    if (view === undefined || changesScopeId(view) !== scopeId) return undefined;
    const previous = view.previousDiffKeys[path];
    delete view.previousDiffKeys[path];
    return previous;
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
    const previousId = changesScopeId(view);
    const previouslyShown = view.scope === 'branch' && scope === 'branch' ? shownDiffKeys(key, previousId) : {};
    view.scope = scope;
    if (opts?.commitSha !== undefined) view.commitSha = opts.commitSha;
    if (opts?.baseRef !== undefined) view.baseRef = opts.baseRef;
    if (opts?.turnNumber !== undefined) view.turnNumber = opts.turnNumber;
    if (nextTurns !== undefined) view.turnNumbers = nextTurns;
    if (changesScopeId(view) !== previousId) view.previousDiffKeys = previouslyShown;
    if (changed) {
      view.error = null;
      view.missingBase = null;
      if (scope !== 'commit' && scope !== 'branch') view.revision = null;
      const shown = shownChangesScope(view);
      if (shown === 'commit' || shown === 'branch' || shown === 'turn') view.loading = true;
    }
    return view;
  }

  function beginViewLoad(key: string, preserve: boolean): number {
    const seq = ++generation;
    viewSeqs.set(key, seq);
    const view = viewOf(key);
    if (view.status !== null) {
      view.refreshing = true;
      const shown = shownChangesScope(view);
      if (!preserve && shown !== 'commit' && shown !== 'branch') view.loading = false;
    } else {
      view.loading = true;
      view.error = null;
    }
    return seq;
  }

  function commitStatus(
    key: string,
    seq: number,
    status: GitStatusEntry,
    revision: GitRevisionChanges | null,
    missingBase: string | null = null,
  ): void {
    if (!isViewSeqCurrent(key, seq)) return;
    const view = viewOf(key);
    view.status = status;
    view.revision = revision;
    view.missingBase = missingBase;
    const listed = new Set(revision?.files.map(({ path }) => path));
    view.previousDiffKeys = Object.fromEntries(Object.entries(view.previousDiffKeys).filter(([path]) => listed.has(path)));
    view.statusVersion += 1;
    view.loading = false;
    view.refreshing = false;
    view.error = null;
    view.staleError = status.statsError ?? null;
  }

  function commitTurnChanges(
    key: string,
    seq: number,
    changes: readonly TurnFileHistoryChange[] | 'unrecorded',
    staleError: string | null = null,
  ): void {
    if (!isViewSeqCurrent(key, seq)) return;
    const view = viewOf(key);
    view.turnChanges = changes;
    view.loading = false;
    view.refreshing = false;
    view.error = null;
    view.staleError = staleError;
  }

  function failViewLoad(key: string, seq: number, message: string, source: 'status' | 'content', gitMissing = false): void {
    if (!isViewSeqCurrent(key, seq)) return;
    const view = viewOf(key);
    view.loading = false;
    view.refreshing = false;
    view.error = message;
    view.errorSource = source;
    view.gitMissing = gitMissing;
    view.staleError = null;
  }

  function markStale(key: string, message: string): void {
    const view = peekView(key);
    if (view && view.error === null) view.staleError = message;
  }

  function applyDefaultCollapse(key: string, paths: readonly string[]): void {
    const token = collapseToken(key);
    if (collapsedByScope.value[token] !== undefined) return;
    const next: Record<string, true> = {};
    for (const path of paths) {
      if (isGeneratedChangePath(path)) next[path] = true;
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
    view.expandedContextByPath = { ...view.expandedContextByPath, [path]: Math.max(contextLines, view.expandedContextByPath[path] ?? 0) };
    setFileCollapsed(key, path, false);
  }

  function revealedLinesOf(cacheKey: string): readonly DiffLineRange[] {
    return revealedLines.value[cacheKey] ?? [];
  }

  function revealLines(cacheKey: string, range: DiffLineRange): void {
    revealedLines.value[cacheKey] = [...revealedLinesOf(cacheKey), range];
  }

  function diffCacheKey(viewKey: string, scopeToken: string, path: string): string {
    return `${viewKey}\0${scopeToken}\0${path}`;
  }

  function diffOf(cacheKey: string): ChangesFileDiffState | undefined {
    return diffs.value[cacheKey];
  }

  function beginDiffLoad(cacheKey: string): number {
    const seq = ++generation;
    diffSeqs.set(cacheKey, seq);
    const existing = diffs.value[cacheKey];
    if (existing !== undefined && existing.fetchedVersion !== undefined) {
      diffs.value[cacheKey] = { ...existing, loading: false, refreshing: true, error: existing.lines.length > 0 ? existing.error : undefined };
    } else {
      diffs.value[cacheKey] = { lines: [], loading: true };
    }
    return seq;
  }

  function commitDiff(cacheKey: string, seq: number, state: Omit<ChangesFileDiffState, 'loading' | 'refreshing'>): void {
    if (diffSeqs.get(cacheKey) !== seq) return;
    const replaced = forgetPreviousDiff(cacheKey);
    const existing = diffs.value[cacheKey];
    const previous = existing?.lines ?? [];
    const shown = existing?.fetchedVersion === undefined && replaced !== undefined ? diffOf(replaced)?.lines ?? [] : previous;
    if (sameLines(shown, state.lines)) {
      diffs.value[cacheKey] = { ...state, lines: shown, loading: false, refreshing: false };
      return;
    }
    const revealed = revealedLines.value[cacheKey];
    if (revealed !== undefined && previous.length > 0 && state.lines.length > 0) {
      revealedLines.value[cacheKey] = followOldLineRanges(revealed, previous, state.lines);
    }
    diffs.value[cacheKey] = { ...state, loading: false, refreshing: false };
  }

  function failDiff(cacheKey: string, seq: number, message: string): void {
    if (diffSeqs.get(cacheKey) !== seq) return;
    forgetPreviousDiff(cacheKey);
    const existing = diffs.value[cacheKey];
    diffs.value[cacheKey] = {
      ...(existing ?? { lines: [] }),
      loading: false,
      refreshing: false,
      error: message,
    };
  }

  function scrollTopOf(key: string): number {
    return scrollTopByView.value[key] ?? 0;
  }

  function setScrollTop(key: string, top: number): void {
    scrollTopByView.value[key] = top;
  }

  function clearDiffsMatching(matches: (key: string) => boolean): void {
    for (const key of Object.keys(diffs.value)) {
      if (matches(key)) delete diffs.value[key];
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
    for (const key of diffSeqs.keys()) {
      if (key.startsWith(prefix)) diffSeqs.delete(key);
    }
    for (const key of Object.keys(collapsedByScope.value)) {
      if (key.startsWith(prefix)) delete collapsedByScope.value[key];
    }
    for (const key of Object.keys(scrollTopByView.value)) {
      if (key === sessionId || key.startsWith(prefix)) delete scrollTopByView.value[key];
    }
    for (const key of Object.keys(panelStates.value)) {
      if (key.startsWith(prefix)) delete panelStates.value[key];
    }
    for (const key of Object.keys(revealedLines.value)) {
      if (key.startsWith(prefix)) delete revealedLines.value[key];
    }
    clearDiffsMatching((key) => key.startsWith(prefix));
  }

  function $reset(): void {
    views.value = {};
    diffs.value = {};
    collapsedByScope.value = {};
    revealedLines.value = {};
    scrollTopByView.value = {};
    panelStates.value = {};
    panelWidth.value = null;
    viewSeqs.clear();
    diffSeqs.clear();
  }

  return {
    views,
    diffs,
    collapsedByScope,
    scrollTopByView,
    scrollTopOf,
    setScrollTop,
    panelStateOf,
    panelWidth,
    prefs,
    viewOf,
    peekView,
    isViewSeqCurrent,
    setScope,
    beginViewLoad,
    commitStatus,
    commitTurnChanges,
    failViewLoad,
    markStale,
    applyDefaultCollapse,
    isFileCollapsed,
    setFileCollapsed,
    setAllCollapsed,
    setExpandedContext,
    revealedLinesOf,
    revealLines,
    diffCacheKey,
    diffOf,
    previousDiffKeyOf,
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
