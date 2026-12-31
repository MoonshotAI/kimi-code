<script setup lang="ts">
import { computed, inject, markRaw, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, provide, ref, shallowRef, watch, type ShallowRef } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, EmptyState, focusMenuContainerItem, Icon, isImeKeyEvent, Menu, MenuItem, Spinner } from '../../ui';
import type { DiffLineRange } from '../../core/client';
import { isEditableTarget, isFindKeyEvent, isSelectAllKeyEvent, isWindowsPath, normalizeRelativePath, pathRelativeTo, resolveLocalPath } from '../../core/lib';
import { toast } from '../../client/client';
import { OpenInServiceKey, type OpenInAppEntry } from '../../client/contracts';
import { useChanges, type BaseCheck, type ChangeFileSummary } from '../../client/composables';
import {
  changesScopeId,
  changesScopeToken,
  changesStore,
  changesViewKey,
  lacksChangeDetails,
  shownChangesScope,
  type ChangesCommentAnchor,
  type ChangesDisplayPrefs,
  type ChangesFileDiffState,
  type ChangesPanelScope,
} from '../../client/stores';
import ChangesHeader from './ChangesHeader.vue';
import ChangesScopeMenu from './ChangesScopeMenu.vue';
import ChangesToolbar from './ChangesToolbar.vue';
import ChangesFileTree from './ChangesFileTree.vue';
import ChangesFileCard from './ChangesFileCard.vue';
import ChangesCommitMeta from './ChangesCommitMeta.vue';
import ChangesCommentBox from './ChangesCommentBox.vue';
import ChangesTip from './ChangesTip.vue';
import { codeOf, followPick, oldLinesOf, pickOf, rangeLabel, rangePayload, samePick, targetOf, type CommentPick, type CommentRangePayload, type DiffCommentTarget } from './commentRange';
import { captureScroll, restoreScroll } from './panelScroll';
import { extendSelectionOnSide, splitSelectionText, splitSideAt } from './splitSelection';
import { countBranchCommits, formatCommitCount } from './branchCommits';
import { CommentSessionKey } from './commentSession';
import { baseOfPath, groupChangeFiles, orderChangeFiles } from './changesNavigation';
import { useSlide } from './changesMotion';
import { useSmoothScroll } from './useSmoothScroll';
import {
  appendHunksRangeSelection,
  CHANGES_CARD_CHROME_HEIGHT,
  CHANGES_DEFAULT_ROW_HEIGHT,
  CHANGES_OVERSCAN_PX,
  CHANGES_REFILL_MARGIN_PX,
  CHANGES_VIRTUALIZE_MIN_ROWS,
  ChangesViewportKey,
  hunkIdOfNode,
  nextCardSlice,
  type CardViewportSlice,
} from './changesViewport';
import { buildHunks, countDiffLinesForLayout } from './diffModel';
import { hasDisplayNoneAncestor } from '../lib/virtualWindow';
import FileTreeSidebarFrame from '../FileTreeSidebarFrame.vue';
import { useAnchoredMenu } from '../composables/useAnchoredMenu';
import { useCopyFeedback } from '../composables/useCopyFeedback';
import { openFileContextMenu } from '../chat/fileContextMenu';

const props = withDefaults(
  defineProps<{
    sessionId?: string | null;
    cwd?: string;
    root?: string;
    roots?: readonly string[];
    turnNumber?: number | null;
  }>(),
  { sessionId: null, roots: () => [], turnNumber: null },
);

const emit = defineEmits<{
  selectRoot: [root: string];
  openFile: [path: string];
  openFileTab: [path: string];
  attachComment: [payload: { path: string; line: number; side: 'old' | 'new'; code: string; comment: string; range?: CommentRangePayload; outdated?: boolean }];
}>();

const { t } = useI18n();
const store = changesStore();
const {
  effectiveBaseRef,
  changeFilesOf,
  loadChanges,
  loadChangeDiff,
  checkBase,
  refreshChanges,
  probeChanges,
  probeFileChanges,
} = useChanges();
const openInService = inject(OpenInServiceKey, undefined);

const panelEl = ref<HTMLElement>();
const listEl = ref<HTMLElement>();
const toolbarRef = ref<InstanceType<typeof ChangesToolbar>>();
const pointerInside = ref(false);
const focusInside = ref(false);

const viewKey = computed(() => changesViewKey(props.sessionId ?? '', props.root));
const panelState = computed(() => store.panelStateOf(viewKey.value));
const currentPath = computed({
  get: () => panelState.value.currentPath,
  set: (path) => { panelState.value.currentPath = path; },
});
const view = computed(() => (props.sessionId ? store.viewOf(viewKey.value) : null));
const scope = computed<ChangesPanelScope>(() => (view.value ? shownChangesScope(view.value) : 'uncommitted'));
const prefs = computed(() => store.prefs);
const gitStatus = computed(() => view.value?.status ?? null);
const unread = computed(() =>
  gitStatus.value === null && files.value.length === 0 &&
  (view.value?.loading === true || (view.value !== null && view.value.error !== null && !view.value.gitMissing)),
);
const olderHost = computed(() => lacksChangeDetails(gitStatus.value));

function absPathOf(path: string): string {
  const base = props.root ?? props.cwd;
  if (!base) return path;
  const windows = isWindowsPath(path) || isWindowsPath(base);
  if (windows) {
    const unifiedBase = normalizeRelativePath(base);
    const rel = pathRelativeTo(normalizeRelativePath(path), unifiedBase);
    if (rel !== null) return resolveLocalPath(base, path);
  }
  return resolveLocalPath(base, path);
}

const files = computed(() =>
  props.sessionId ? orderChangeFiles(changeFilesOf(viewKey.value, props.cwd), prefs.value) : [],
);
const sections = computed(() => groupChangeFiles(files.value, prefs.value.groupByFolder, t('diff.rootFolder')));

const TREE_ALLOWANCE = 240;
const UNIFIED_MIN_WIDTH = 480;
const SPLIT_MIN_WIDTH = 760;
const COMPACT_TOOLBAR_WIDTH = 520;
const CARD_GAP = 12;
const REFRESHED_MS = 1500;
const HEAVY_LIST_ELEMENTS = 5000;

const panelWidth = computed({
  get: () => store.panelWidth,
  set: (width) => { store.panelWidth = width; },
});
let settled = false;
const treeWidth = ref(TREE_ALLOWANCE);
const treeOverlayOpen = computed({
  get: () => panelState.value.treeOverlayOpen,
  set: (open) => { panelState.value.treeOverlayOpen = open; },
});
const treeFrameRef = ref<HTMLElement>();
const treeRef = ref<InstanceType<typeof ChangesFileTree>>();
let resizeObserver: ResizeObserver | null = null;

function treeDockable(layout: 'unified' | 'split'): boolean {
  const width = panelWidth.value ?? Number.POSITIVE_INFINITY;
  return width >= (layout === 'split' ? SPLIT_MIN_WIDTH : UNIFIED_MIN_WIDTH) + TREE_ALLOWANCE;
}

const effectiveLayout = computed<'unified' | 'split'>(() => {
  const layout = prefs.value.layout;
  if (layout !== 'auto') return layout;
  const width = panelWidth.value ?? Number.POSITIVE_INFINITY;
  const diffArea = width - (prefs.value.showTree && treeDockable('unified') ? treeWidth.value : 0);
  return diffArea >= SPLIT_MIN_WIDTH ? 'split' : 'unified';
});
const treeDocked = computed(() => treeDockable(prefs.value.layout === 'split' ? 'split' : 'unified'));
const compactToolbar = computed(() => panelWidth.value !== null && panelWidth.value < COMPACT_TOOLBAR_WIDTH);
const treeVisible = computed(() => (treeDocked.value ? prefs.value.showTree : treeOverlayOpen.value));

watch(treeDocked, () => {
  treeOverlayOpen.value = false;
});

function listIsHeavy(): boolean {
  return (listEl.value?.getElementsByTagName('*').length ?? 0) > HEAVY_LIST_ELEMENTS;
}

const treeSlide = useSlide({
  kind: () => (treeDocked.value && !listIsHeavy() ? 'width' : 'overlay'),
  enter: '--duration-slow',
  leave: '--duration-slow',
  easing: '--ease-in-out',
  skip: () => !settled,
});
const bannerSlide = useSlide({ kind: 'height', fade: true });

function toggleTree(): void {
  if (treeDocked.value) {
    store.updatePrefs({ showTree: !prefs.value.showTree });
    return;
  }
  treeOverlayOpen.value = !treeOverlayOpen.value;
}

function onToggleDir(path: string, collapsed: boolean): void {
  const next = new Set(panelState.value.collapsedDirs);
  if (collapsed) next.add(path);
  else next.delete(path);
  panelState.value.collapsedDirs = next;
}

function onTreeSelect(path: string): void {
  scrollToFile(path);
  if (!treeDocked.value) treeOverlayOpen.value = false;
}

function onDocMousedownForTree(event: MouseEvent): void {
  const target = event.target as Element | null;
  if (!target || !panelEl.value?.contains(target)) return;
  if (treeFrameRef.value?.contains(target)) return;
  if (target.closest?.('.ctb-tree, .ctb-more, .ctb-display-menu')) return;
  // Closing the tree moves the commit card's buttons, so a press on one of them has to finish first.
  if (target.closest?.('.ccm button')) {
    document.addEventListener('click', () => { treeOverlayOpen.value = false; }, { once: true });
    return;
  }
  treeOverlayOpen.value = false;
}

watch(treeOverlayOpen, (open, wasOpen) => {
  if (typeof document === 'undefined') return;
  document.removeEventListener('mousedown', onDocMousedownForTree, true);
  if (!open) return;
  document.addEventListener('mousedown', onDocMousedownForTree, true);
  if (wasOpen === false) void nextTick(() => treeRef.value?.focusFilter());
}, { immediate: true });

const anyExpanded = computed(() => files.value.some((f) => !store.isFileCollapsed(viewKey.value, f.path)));

const scopeCounts = computed(() => {
  const raw = files.value;
  const gitFiles = gitStatus.value?.files ?? [];
  const countFor = (s: ChangesPanelScope): number => {
    if (s === 'turn') return Array.isArray(view.value?.turnChanges) ? view.value.turnChanges.length : 0;
    if (s === 'branch') return scope.value === 'branch' ? raw.length : 0;
    if (s === 'staged') return gitFiles.filter((f) => f.indexStatus !== 'unchanged' && f.indexStatus !== 'untracked').length;
    if (s === 'unstaged') return gitFiles.filter((f) => f.worktreeStatus !== 'unchanged').length;
    if (olderHost.value) return Object.keys(gitStatus.value?.entries ?? {}).length;
    return gitFiles.length || (scope.value === 'uncommitted' ? raw.length : 0);
  };
  return {
    turn: countFor('turn'),
    uncommitted: countFor('uncommitted'),
    staged: countFor('staged'),
    unstaged: countFor('unstaged'),
    branch: countFor('branch'),
  };
});

watch(
  () => props.turnNumber,
  (turnNumber) => {
    if (!props.sessionId || turnNumber === null || turnNumber === undefined) return;
    const current = view.value;
    if (current && current.turnNumber === null) {
      store.setScope(viewKey.value, current.scope, { turnNumber });
    }
  },
  { immediate: true },
);

watch(
  () => [
    props.sessionId,
    props.root,
    view.value?.scope,
    view.value?.commitSha,
    view.value?.baseRef,
    view.value?.turnNumber,
    view.value?.turnNumbers.join(','),
  ] as const,
  ([sessionId, root]) => {
    if (!sessionId) return;
    void loadChanges(sessionId, { root });
  },
  { immediate: true },
);

watch(
  () => (view.value ? changesScopeToken(view.value) : ''),
  (token, prev) => {
    if (!props.sessionId || !token || token === prev) return;
    for (const file of files.value) {
      if (!store.isFileCollapsed(viewKey.value, file.path)) requestFileDiff(file, false);
    }
  },
  { immediate: true },
);

function diffKeyOf(path: string): string {
  const id = view.value ? changesScopeId(view.value) : 'uncommitted';
  return store.diffCacheKey(viewKey.value, id, path);
}

const heldDiff = shallowRef<{ key: string; diff: ChangesFileDiffState | undefined } | null>(null);

function diffFor(path: string): ChangesFileDiffState | undefined {
  const key = cardDiffKey(path);
  return heldDiff.value?.key === key ? heldDiff.value.diff : store.diffOf(key);
}

function cardDiffKey(path: string): string {
  return store.previousDiffKeyOf(viewKey.value, path) ?? diffKeyOf(path);
}

const PROBE_INTERVAL_MS = 1500;
const PROBE_MAX_FILES = 8;
let probeTimer: ReturnType<typeof setTimeout> | null = null;
let probeActive = false;

function panelShown(): boolean {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return false;
  const el = panelEl.value;
  return el !== undefined && el.isConnected && el.getClientRects().length > 0;
}

function stopProbing(): void {
  probeActive = false;
  if (probeTimer) clearTimeout(probeTimer);
  probeTimer = null;
}

function scheduleProbe(delay = PROBE_INTERVAL_MS): void {
  if (probeTimer) clearTimeout(probeTimer);
  probeTimer = probeActive ? setTimeout(() => void runProbe(), delay) : null;
}

function onScreenFiles(): ChangeFileSummary[] {
  const list = listEl.value;
  if (!list) return [];
  const top = list.scrollTop;
  const bottom = top + list.clientHeight;
  const byPath = new Map(files.value.map((file) => [file.path, file]));
  const shown: ChangeFileSummary[] = [];
  for (const card of list.querySelectorAll<HTMLElement>('.cfc[data-path]')) {
    if (card.offsetTop >= bottom) break;
    if (card.offsetTop + card.offsetHeight <= top) continue;
    const file = byPath.get(card.dataset.path ?? '');
    if (!file || store.isFileCollapsed(viewKey.value, file.path)) continue;
    shown.push(file);
    if (shown.length >= PROBE_MAX_FILES) break;
  }
  return shown;
}

async function runProbe(): Promise<void> {
  probeTimer = null;
  const sessionId = props.sessionId;
  if (sessionId && panelShown()) {
    try {
      const reloaded = await probeChanges(sessionId, { root: props.root });
      const shown = reloaded ? [] : onScreenFiles();
      for (const file of shown) {
        if (store.diffOf(diffKeyOf(file.path))?.error) requestFileDiff(file, true);
      }
      const onWorktree = scope.value === 'uncommitted' || scope.value === 'unstaged';
      const onScreen = onWorktree ? shown.filter((file) => file.status !== 'deleted') : [];
      if (onScreen.length > 0) {
        const changed = new Set(await probeFileChanges(sessionId, onScreen.map((file) => file.path), { root: props.root }));
        for (const file of onScreen) {
          if (changed.has(file.path)) requestFileDiff(file, true);
        }
      }
    } catch {
    }
  }
  if (probeActive && !probeTimer) scheduleProbe();
}

function startProbing(): void {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
  probeActive = true;
  scheduleProbe();
}

function probeNow(): void {
  if (!probeActive) return;
  scheduleProbe(0);
}

function onVisibilityChange(): void {
  if (document.visibilityState === 'hidden') {
    stopProbing();
    return;
  }
  startProbing();
  probeNow();
}

function requestFileDiff(file: ChangeFileSummary, force = false): void {
  if (!props.sessionId) return;
  void loadChangeDiff(props.sessionId, file.path, {
    root: props.root,
    cwd: props.cwd,
    sourcePath: file.sourcePath,
    originalPath: file.originalPath,
    turnNumber: file.turnNumber,
    binary: file.binary,
    oversize: file.oversize,
    partlyStaged: scope.value === 'uncommitted' && file.stagedState === 'part' && file.status !== 'conflicted',
    contextLines: view.value?.expandedContextByPath[file.path],
    force,
  });
}

function toggleFile(file: ChangeFileSummary): void {
  const key = viewKey.value;
  const collapse = !store.isFileCollapsed(key, file.path);
  store.setFileCollapsed(key, file.path, collapse);
  if (!collapse) requestFileDiff(file);
}

function toggleCollapseAll(): void {
  const collapse = anyExpanded.value;
  store.setAllCollapsed(viewKey.value, files.value.map((f) => f.path), collapse);
  if (!collapse) {
    for (const file of files.value) requestFileDiff(file);
  }
}

function revealLines(file: ChangeFileSummary, range: DiffLineRange, contextLines?: number): void {
  store.revealLines(diffKeyOf(file.path), range);
  if (contextLines === undefined) return;
  store.setExpandedContext(viewKey.value, file.path, contextLines);
  requestFileDiff(file, true);
}

const smoothScroll = useSmoothScroll(listEl);
let followScroll = true;

function onUserScroll(event: Event): void {
  if (event instanceof KeyboardEvent && !smoothScroll.isScrollKey(event)) return;
  followScroll = true;
  smoothScroll.stop();
}

function cardOf(path: string): HTMLElement | undefined {
  const list = listEl.value;
  if (!list) return undefined;
  return [...list.querySelectorAll<HTMLElement>('.cfc[data-path]')].find((el) => el.dataset.path === path);
}

function scrollToFile(path: string): void {
  const target = cardOf(path);
  if (!target) return;
  currentPath.value = path;
  followScroll = false;
  smoothScroll.scrollTo(() => (target.isConnected ? target.offsetTop - CARD_GAP : null));
  if (store.isFileCollapsed(viewKey.value, path)) {
    const file = files.value.find((f) => f.path === path);
    if (file) toggleFile(file);
  }
}

const panelActive = ref(true);
const viewportHeight = shallowRef(0);
const hasLaidOutViewport = shallowRef(false);
const hiddenVirtualized = shallowRef(false);
const cardSlices = new Map<string, ShallowRef<CardViewportSlice | null>>();
let listResizeObserver: ResizeObserver | null = null;
let measureScheduled = false;
let lastMeasuredActivePath: string | null = null;

function sliceSlot(path: string): ShallowRef<CardViewportSlice | null> {
  let slot = cardSlices.get(path);
  if (slot === undefined) {
    slot = shallowRef<CardViewportSlice | null>(null);
    cardSlices.set(path, slot);
  }
  return slot;
}

function setCardSlice(path: string, next: CardViewportSlice | null): void {
  const slot = sliceSlot(path);
  const prev = slot.value;
  if (prev === next) return;
  if (prev !== null && next !== null && prev.startY === next.startY && prev.endY === next.endY) return;
  slot.value = next;
}

const totalExpandedRows = computed(() => {
  let total = 0;
  for (const file of files.value) {
    if (store.isFileCollapsed(viewKey.value, file.path)) continue;
    const diff = diffFor(file.path);
    if (diff) total += diff.lines.length;
  }
  return total;
});

const virtualEnabled = computed(
  () => (viewportHeight.value > 0 || hiddenVirtualized.value) && totalExpandedRows.value > CHANGES_VIRTUALIZE_MIN_ROWS,
);

function updateViewportHeight(el: HTMLElement, measured: number): number {
  if (measured > 0) {
    hasLaidOutViewport.value = true;
    hiddenVirtualized.value = false;
    if (Math.abs(measured - viewportHeight.value) > 0.5) viewportHeight.value = measured;
    return measured;
  }
  if (hasLaidOutViewport.value) {
    // Panel was collapsed or hidden (`display: none`): keep last non-zero height so we never un-virtualize.
    return 0;
  }
  if (hasDisplayNoneAncestor(el)) {
    hiddenVirtualized.value = true;
    for (const path of cardSlices.keys()) setCardSlice(path, null);
  }
  return 0;
}

function estimateSlicesBeforePaint(allowDomFallback = true): void {
  if (totalExpandedRows.value <= CHANGES_VIRTUALIZE_MIN_ROWS) return;
  const list = listEl.value;
  if (!list) return;
  const height = updateViewportHeight(list, list.clientHeight);
  if (height <= 0) return;

  const scrollTop = list.scrollTop;
  if (allowDomFallback && scrollTop > 0) {
    measureViewportFromDom();
    return;
  }
  const layout = effectiveLayout.value;
  let cursor = CARD_GAP;
  for (const section of sections.value) {
    if (section.label) cursor += 32;
    for (const file of section.files) {
      const collapsed = store.isFileCollapsed(viewKey.value, file.path);
      const diff = collapsed ? undefined : diffFor(file.path);
      let bodyHeight = 0;
      if (!collapsed) {
        if (!diff || (diff.loading && diff.lines.length === 0)) bodyHeight = 96;
        else if (diff.binary || diff.unavailable || diff.lines.length === 0) bodyHeight = 48;
        else bodyHeight = countDiffLinesForLayout(diff.lines, layout) * CHANGES_DEFAULT_ROW_HEIGHT;
      }
      const cardHeight = CHANGES_CARD_CHROME_HEIGHT + bodyHeight;
      const topInView = cursor - scrollTop;
      const bottomInView = topInView + cardHeight;
      const bodyTopInView = topInView + 40;
      const prev = cardSlices.get(file.path)?.value ?? null;
      setCardSlice(
        file.path,
        collapsed ? null : nextCardSlice(prev, topInView, bottomInView, bodyTopInView, bodyHeight, height),
      );
      cursor += cardHeight + CARD_GAP;
    }
  }
}

function measureViewportFromDom(): void {
  if (totalExpandedRows.value <= CHANGES_VIRTUALIZE_MIN_ROWS) return;
  const list = listEl.value;
  if (!list) return;
  const height = updateViewportHeight(list, list.clientHeight);
  if (height <= 0) return;

  const listRect = list.getBoundingClientRect();
  if (listRect.height <= 0) {
    estimateSlicesBeforePaint(false);
    return;
  }
  const listTop = listRect.top;
  const cards = list.querySelectorAll<HTMLElement>('.cfc[data-path]');
  const updates: Array<{ path: string; next: CardViewportSlice | null }> = [];
  let anyMeasured = false;
  let activePath: string | null = null;

  for (const card of cards) {
    const path = card.dataset.path;
    if (path === undefined) continue;
    const rect = card.getBoundingClientRect();
    if (rect.height > 0) anyMeasured = true;
    const topInView = rect.top - listTop;
    const bottomInView = rect.bottom - listTop;
    if (topInView <= CARD_GAP) activePath = path;

    const prev = cardSlices.get(path)?.value ?? null;
    if (bottomInView < -CHANGES_OVERSCAN_PX || topInView > height + CHANGES_OVERSCAN_PX) {
      if (prev !== null) updates.push({ path, next: null });
      continue;
    }
    if (prev === null && (bottomInView < -CHANGES_REFILL_MARGIN_PX || topInView > height + CHANGES_REFILL_MARGIN_PX)) {
      continue;
    }
    const body = card.querySelector<HTMLElement>('.cfc-body');
    if (!body || store.isFileCollapsed(viewKey.value, path)) {
      if (prev !== null) updates.push({ path, next: null });
      continue;
    }
    const bodyRect = body.getBoundingClientRect();
    const bodyTopInView = bodyRect.top - listTop;
    const measuredBodyHeight = Math.max(bodyRect.height, body.scrollHeight);
    const bodyHeight = measuredBodyHeight > 0 ? measuredBodyHeight : Math.max(0, bottomInView - bodyTopInView);
    const next = nextCardSlice(
      prev,
      topInView,
      Math.max(bottomInView, bodyTopInView + bodyHeight),
      bodyTopInView,
      bodyHeight,
      height,
    );
    if (next !== prev) updates.push({ path, next });
  }

  if (!anyMeasured) {
    estimateSlicesBeforePaint(false);
    return;
  }

  lastMeasuredActivePath = activePath;
  for (const { path, next } of updates) {
    setCardSlice(path, next);
  }
}

function scheduleViewportMeasure(): void {
  if (measureScheduled || totalExpandedRows.value <= CHANGES_VIRTUALIZE_MIN_ROWS) return;
  measureScheduled = true;
  void nextTick(() => {
    measureScheduled = false;
    measureViewportFromDom();
  });
}

watch(files, (list) => {
  const active = new Set(list.map((f) => f.path));
  for (const path of cardSlices.keys()) {
    if (!active.has(path)) cardSlices.delete(path);
  }
  estimateSlicesBeforePaint();
  scheduleViewportMeasure();
});

watch(
  () => [virtualEnabled.value, totalExpandedRows.value, effectiveLayout.value, prefs.value.wrap, prefs.value.hideWhitespace, prefs.value.groupByFolder] as const,
  () => {
    estimateSlicesBeforePaint();
    scheduleViewportMeasure();
  },
);

watch(
  listEl,
  (el) => {
    listResizeObserver?.disconnect();
    listResizeObserver = null;
    if (!el) {
      viewportHeight.value = 0;
      hasLaidOutViewport.value = false;
      hiddenVirtualized.value = false;
      return;
    }
    if (typeof ResizeObserver !== 'undefined') {
      listResizeObserver = new ResizeObserver((entries) => {
        const nextHeight = entries[entries.length - 1]?.contentRect.height;
        if (nextHeight !== undefined) updateViewportHeight(el, nextHeight);
        if (totalExpandedRows.value > CHANGES_VIRTUALIZE_MIN_ROWS) measureViewportFromDom();
      });
      listResizeObserver.observe(el);
    }
    if (totalExpandedRows.value > CHANGES_VIRTUALIZE_MIN_ROWS) {
      updateViewportHeight(el, el.clientHeight);
      estimateSlicesBeforePaint();
      measureViewportFromDom();
    }
  },
  { flush: 'post' },
);

provide(ChangesViewportKey, {
  enabled: virtualEnabled,
  panelActive,
  sliceFor: (path: string) => sliceSlot(path).value,
  requestMeasure: scheduleViewportMeasure,
});

let scrollRaf = 0;
function onListScroll(): void {
  if (virtualEnabled.value) measureViewportFromDom();
  if (scrollRaf) return;
  scrollRaf = requestAnimationFrame(() => {
    scrollRaf = 0;
    const list = listEl.value;
    if (!list) return;
    store.setScrollTop(viewKey.value, list.scrollTop);
    if (!followScroll) return;
    if (virtualEnabled.value) {
      if (lastMeasuredActivePath) currentPath.value = lastMeasuredActivePath;
      return;
    }
    const cards = list.querySelectorAll<HTMLElement>('.cfc[data-path]');
    let active: string | null = null;
    for (const card of cards) {
      if (card.offsetTop <= list.scrollTop + CARD_GAP) active = card.dataset.path ?? null;
      else break;
    }
    if (active) currentPath.value = active;
  });
}

function moveFile(delta: number): void {
  const list = files.value;
  if (list.length === 0) return;
  const idx = list.findIndex((f) => f.path === currentPath.value);
  const next = idx < 0 ? (delta > 0 ? 0 : list.length - 1) : Math.max(0, Math.min(list.length - 1, idx + delta));
  const file = list[next];
  if (file) scrollToFile(file.path);
}

const scopeMenuRef = ref<InstanceType<typeof ChangesScopeMenu> | null>(null);
const baseMenuRef = ref<InstanceType<typeof ChangesScopeMenu> | null>(null);
const fileMenuRef = ref<InstanceType<typeof Menu> | null>(null);
const scopeMenu = useAnchoredMenu(scopeMenuRef, undefined, { followSize: true });
const baseMenu = useAnchoredMenu(baseMenuRef, undefined, { followSize: true });
const fileMenu = useAnchoredMenu(fileMenuRef, undefined, { followSize: true });

watch(scope, (next) => {
  if (next !== 'branch') baseMenu.close();
});

function closeMenus(): void {
  scopeMenu.close();
  baseMenu.close();
  fileMenu.close();
}

function openScopeMenu(event: MouseEvent): void {
  baseMenu.close();
  fileMenu.close();
  void scopeMenu.toggle(event);
}

function openBaseMenu(event: MouseEvent): void {
  scopeMenu.close();
  fileMenu.close();
  void baseMenu.toggle(event);
}

function onSelectScope(next: ChangesPanelScope): void {
  scopeMenu.close();
  currentPath.value = null;
  if (!props.sessionId) return;
  const key = viewKey.value;
  if (next === 'commit') {
    const first = view.value?.commitSha ?? gitStatus.value?.commits?.[0]?.sha ?? null;
    store.setScope(key, 'commit', { commitSha: first });
    return;
  }
  if (next === 'turn') {
    store.setScope(key, 'turn', { turnNumber: props.turnNumber ?? null, turnNumbers: [] });
    return;
  }
  store.setScope(key, next);
}

function onSelectCommit(sha: string): void {
  scopeMenu.close();
  currentPath.value = null;
  if (!props.sessionId) return;
  store.setScope(viewKey.value, 'commit', { commitSha: sha });
}

function onSelectBase(ref: string): void {
  baseMenu.close();
  if (!props.sessionId) return;
  store.setScope(viewKey.value, 'branch', { baseRef: ref });
}

async function checkBaseRef(ref: string): Promise<BaseCheck> {
  return props.sessionId ? checkBase(props.sessionId, ref, { root: props.root }) : 'failed';
}

const missingBase = computed(() => (scope.value === 'branch' ? view.value?.missingBase ?? null : null));

const fileMenuTarget = ref<ChangeFileSummary | null>(null);
const editorCatalog = ref<OpenInAppEntry[]>([]);

async function openFileMenu(file: ChangeFileSummary, event: MouseEvent): Promise<void> {
  scopeMenu.close();
  baseMenu.close();
  resetPathCopy();
  fileMenuTarget.value = file;
  editorCatalog.value = [];
  await fileMenu.toggleAnchored(event, 'right');
  if (!fileMenu.open.value) return;
  editorCatalog.value = openInService ? await openInService.catalog('file', absPathOf(file.sourcePath ?? file.path)) : [];
}

const { state: pathCopy, copy: copyPath, reset: resetPathCopy } = useCopyFeedback(() => fileMenu.close());
const copyPathLabel = computed(() => {
  if (pathCopy.value === 'copied') return t('diff.copied');
  return pathCopy.value === 'failed' ? t('sidebar.copyFailed') : t('diff.copyPath');
});

function openInApp(file: ChangeFileSummary, appId: string): void {
  fileMenu.close();
  void openInService?.open(appId, { path: absPathOf(file.sourcePath ?? file.path) });
}

function onFileMenuKeydown(event: KeyboardEvent): void {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
  event.preventDefault();
  focusMenuContainerItem(fileMenuRef.value?.el, event.key, event.shiftKey);
}

provide(CommentSessionKey, panelState.value.commentSession);
const comment = computed(() => panelState.value.comment);
const commentDraft = computed({
  get: () => panelState.value.commentDraft,
  set: (draft) => { panelState.value.commentDraft = draft; },
});

const openComment = computed(() => {
  const anchor = comment.value;
  if (!anchor || anchor.key !== diffKeyOf(anchor.path)) return null;
  const listed = files.value.some((file) => file.path === anchor.path);
  const followed = followPick(anchor, listed ? diffFor(anchor.path)?.lines ?? [] : [], prefs.value.hideWhitespace);
  const pick: CommentPick = followed ?? { side: anchor.side, covered: anchor.covered };
  return { path: anchor.path, lost: followed === null, pick, target: targetOf(pick.covered.at(-1)!, pick.side) };
});
const openCommentCode = computed(() => {
  const anchor = comment.value;
  return anchor?.covered.length === 1 ? anchor.covered[0]!.text : openComment.value ? codeOf(openComment.value.pick) : '';
});

function commentOnFile(filePath: string): typeof openComment.value {
  const open = openComment.value;
  return open && !open.lost && open.path === filePath ? open : null;
}

function openExternalUrl(url: string): void {
  window.open(url, '_blank', 'noopener');
}

function setComment(next: ChangesCommentAnchor | null): void {
  heldDiff.value = null;
  const state = panelState.value;
  state.comment = next && markRaw(next);
  state.commentDraft = '';
  state.commentSession.id += 1;
  state.commentSession.caret = null;
}

function onStartComment(file: ChangeFileSummary, target: DiffCommentTarget): void {
  const line = diffFor(file.path)?.lines.find((l) => (target.side === 'old' ? l.oldNo : l.newNo) === target.line);
  if (line) onStartRangeComment(file, pickOf([line], 'unified'));
}

function onStartRangeComment(file: ChangeFileSummary, pick: CommentPick): void {
  const current = commentOnFile(file.path)?.pick;
  if (current && samePick(current, pick)) return;
  setComment({ key: diffKeyOf(file.path), path: file.path, ...pick, lines: diffFor(file.path)?.lines ?? [] });
}

const pickedLines = ref('');

function onPreviewRange(file: ChangeFileSummary, pick: CommentPick | null, byKeyboard: boolean): void {
  if (pick === null) heldDiff.value = null;
  else if (heldDiff.value === null) heldDiff.value = { key: diffKeyOf(file.path), diff: diffFor(file.path) };
  pickedLines.value = pick && byKeyboard && pick.covered.length > 1 ? rangeLabel(pick, t) : '';
}

function submitComment(): void {
  const open = openComment.value;
  if (!open) return;
  const range = rangePayload(open.pick);
  emit('attachComment', {
    path: open.path,
    ...open.target,
    code: openCommentCode.value,
    comment: commentDraft.value.trim(),
    ...(range ? { range } : {}),
    ...(open.lost ? { outdated: true } : {}),
  });
  setComment(null);
  notify(t('diff.commentAdded'));
}

function onListMousedown(event: MouseEvent): void {
  const list = listEl.value;
  if (!list || event.button !== 0) return;
  const selection = window.getSelection();
  const side = splitSideAt(event.target);
  const kept = list.dataset.selectSide;
  if (event.shiftKey && (kept === 'old' || kept === 'new') && selection?.anchorNode && list.contains(selection.anchorNode)) {
    if (side !== null && side !== kept && extendSelectionOnSide(event.target, selection, kept)) event.preventDefault();
    return;
  }
  if (side) list.dataset.selectSide = side;
  else delete list.dataset.selectSide;
}

function cardPathOfNode(node: Node | null, list: HTMLElement): string | undefined {
  if (!node || !list.contains(node)) return undefined;
  const el = node instanceof Element ? node : node.parentElement;
  return el?.closest<HTMLElement>('.cfc[data-path]')?.dataset.path;
}

function rangeIntersectsCardDiff(cardEl: HTMLElement | undefined, range: Range): boolean {
  const bodyEl = cardEl?.querySelector('.cfc-body');
  if (!bodyEl || !range.intersectsNode(bodyEl)) return false;
  const diffNodes = bodyEl.querySelectorAll<HTMLElement>('.cfc-hunk, .cfc-vspace');
  if (diffNodes.length === 0) return false;
  const diffRange = bodyEl.ownerDocument.createRange();
  diffRange.setStartBefore(diffNodes[0]!);
  diffRange.setEndAfter(diffNodes[diffNodes.length - 1]!);
  return (
    range.compareBoundaryPoints(Range.START_TO_END, diffRange) > 0 &&
    range.compareBoundaryPoints(Range.END_TO_START, diffRange) < 0
  );
}

function reconstructListCopy(list: HTMLElement, range: Range, selectSide: string | undefined): string | null {
  const ordered = sections.value.flatMap((section) => section.files);
  if (ordered.length === 0) return null;

  const cardEls = new Map<string, HTMLElement>();
  for (const el of list.querySelectorAll<HTMLElement>('.cfc[data-path]')) {
    const path = el.dataset.path;
    if (path !== undefined) cardEls.set(path, el);
  }

  let firstCard = -1;
  let lastCard = -1;
  for (let i = 0; i < ordered.length; i++) {
    const cardEl = cardEls.get(ordered[i]!.path);
    if (!rangeIntersectsCardDiff(cardEl, range)) continue;
    if (firstCard < 0) firstCard = i;
    lastCard = i;
  }
  if (firstCard < 0 || lastCard < 0) return null;

  const startPath = cardPathOfNode(range.startContainer, list);
  const endPath = cardPathOfNode(range.endContainer, list);
  const firstCardEl = cardEls.get(ordered[firstCard]!.path) ?? null;
  const lastCardEl = cardEls.get(ordered[lastCard]!.path) ?? null;
  const startHunkId = startPath === ordered[firstCard]!.path && firstCardEl
    ? hunkIdOfNode(range.startContainer, firstCardEl)
    : undefined;
  const endHunkId = endPath === ordered[lastCard]!.path && lastCardEl
    ? hunkIdOfNode(range.endContainer, lastCardEl)
    : undefined;

  if (firstCard === lastCard && startHunkId !== undefined && endHunkId !== undefined) return null;

  const layout = effectiveLayout.value;
  const hideWhitespace = prefs.value.hideWhitespace;
  const parts: string[] = [];
  for (let ci = firstCard; ci <= lastCard; ci++) {
    const file = ordered[ci]!;
    if (store.isFileCollapsed(viewKey.value, file.path)) continue;
    const diff = diffFor(file.path);
    if (!diff || diff.lines.length === 0) continue;
    const revealed = store.revealedLinesOf(cardDiffKey(file.path));
    const commented = oldLinesOf(commentOnFile(file.path)?.pick?.covered ?? []);
    const fileHunks = buildHunks(diff.lines, diff.stagingPatches, [...revealed, ...commented]);
    if (fileHunks.length === 0) continue;

    const cardEl = cardEls.get(file.path) ?? null;
    const clipStart = ci === firstCard && startHunkId !== undefined;
    const clipEnd = ci === lastCard && endHunkId !== undefined;
    let firstHunk = 0;
    let lastHunk = fileHunks.length - 1;
    if (clipStart) {
      const found = fileHunks.findIndex((h) => h.id === startHunkId);
      if (found >= 0) firstHunk = found;
    }
    if (clipEnd) {
      const found = fileHunks.findIndex((h) => h.id === endHunkId);
      if (found >= 0) lastHunk = found;
    }
    appendHunksRangeSelection(
      parts,
      fileHunks,
      firstHunk,
      lastHunk,
      cardEl,
      range,
      layout,
      selectSide,
      hideWhitespace,
      clipStart,
      clipEnd,
    );
  }
  return parts.length > 0 ? parts.join('\n') : null;
}

function onListCopy(event: ClipboardEvent): void {
  if (event.defaultPrevented || !listEl.value || isEditableTarget(event.target)) return;
  const side = listEl.value.dataset.selectSide;
  if (virtualEnabled.value && event.clipboardData) {
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.rangeCount > 0) {
      const reconstructed = reconstructListCopy(listEl.value, sel.getRangeAt(0), side);
      if (reconstructed !== null) {
        event.clipboardData.setData('text/plain', reconstructed);
        event.preventDefault();
        return;
      }
    }
  }
  if (side !== 'old' && side !== 'new') return;
  const text = splitSelectionText(listEl.value, window.getSelection(), side);
  if (text === null || !event.clipboardData) return;
  event.clipboardData.setData('text/plain', text);
  event.preventDefault();
}

function onCompositionStart(event: CompositionEvent): void {
  const open = openComment.value;
  if (!open || open.lost || !(event.target as Element).closest('.ccb')) return;
  heldDiff.value = { key: diffKeyOf(open.path), diff: diffFor(open.path) };
}

function onCompositionEnd(): void {
  heldDiff.value = null;
}

function notify(title: string): void {
  toast({ layout: 'bar', mode: 'replace', title, duration: 3200 });
}

const expandedDiffs = computed(() =>
  files.value.filter((file) => !store.isFileCollapsed(viewKey.value, file.path)).map((file) => store.diffOf(diffKeyOf(file.path))),
);

function diffsIdle(): boolean {
  return expandedDiffs.value.every((diff) => !diff?.loading && !diff?.refreshing);
}

function diffsSettled(): Promise<void> {
  return new Promise((resolve) => {
    if (diffsIdle()) {
      resolve();
      return;
    }
    const stop = watch(diffsIdle, (done) => {
      if (!done) return;
      stop();
      resolve();
    });
  });
}

let heldPath: string | null = null;

function holdRevealedFile(): void {
  const path = heldPath;
  if (path === null) return;
  if (followScroll || currentPath.value !== path) {
    heldPath = null;
    return;
  }
  const list = listEl.value;
  const target = cardOf(path);
  if (list && target && !smoothScroll.isRunning()) list.scrollTop = target.offsetTop - CARD_GAP;
  if (diffsIdle()) heldPath = null;
}

function revealRequestedFile(): void {
  const wanted = panelState.value.revealPath;
  const current = view.value;
  if (wanted === null || !current || current.loading || current.refreshing) return;
  panelState.value.revealPath = null;
  const file = files.value.find((f) => (f.sourcePath ?? f.path) === wanted || f.path === wanted);
  if (!file || !cardOf(file.path)) return;
  scrollToFile(file.path);
  heldPath = diffsIdle() ? null : file.path;
}

watch(
  () => [panelState.value.revealPath, view.value?.loading, view.value?.refreshing] as const,
  revealRequestedFile,
  { flush: 'post' },
);
watch(expandedDiffs, holdRevealedFile, { flush: 'post' });

const refreshRequested = ref(false);
const refreshed = ref(false);
let refreshedTimer: ReturnType<typeof setTimeout> | null = null;

function setRefreshed(value: boolean): void {
  if (refreshedTimer) clearTimeout(refreshedTimer);
  refreshedTimer = value ? setTimeout(() => setRefreshed(false), REFRESHED_MS) : null;
  refreshed.value = value;
}

watch(() => (view.value ? `${viewKey.value} ${changesScopeToken(view.value)}` : ''), () => setRefreshed(false));

async function onRefresh(): Promise<void> {
  closeMenus();
  setRefreshed(false);
  if (!props.sessionId) return;
  const key = viewKey.value;
  refreshRequested.value = true;
  const done = await refreshChanges(props.sessionId, { root: props.root });
  refreshRequested.value = false;
  if (!done) return;
  await nextTick();
  await diffsSettled();
  if (key !== viewKey.value || updateError.value !== null || expandedDiffs.value.some((diff) => diff?.error)) return;
  setRefreshed(true);
}

const updateError = computed(() => {
  const error = view.value?.error ?? view.value?.staleError ?? null;
  return error === null ? null : { full: error, reason: error.replace(/^git unavailable at .+?: /, '') };
});

function updatePrefs(patch: Partial<ChangesDisplayPrefs>): void {
  store.updatePrefs(patch);
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    if (isImeKeyEvent(event) || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    if (openComment.value) {
      setComment(null);
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (toolbarRef.value?.isOverlayOpen()) {
      toolbarRef.value.closeOverlays();
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (treeOverlayOpen.value && !treeDocked.value) {
      treeOverlayOpen.value = false;
      event.preventDefault();
      event.stopPropagation();
    }
    return;
  }
  const target = event.target as HTMLElement | null;
  const typing = target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || target?.isContentEditable;
  if (isFindKeyEvent(event)) {
    event.preventDefault();
    event.stopPropagation();
    void toolbarRef.value?.openJump(true);
    return;
  }
  if (typing || event.metaKey || event.ctrlKey || event.altKey) return;
  if (event.key === 'j') {
    event.preventDefault();
    moveFile(1);
  } else if (event.key === 'k') {
    event.preventDefault();
    moveFile(-1);
  }
}

function onWindowKeydown(event: KeyboardEvent): void {
  if (isSelectAllKeyEvent(event)) delete listEl.value?.dataset.selectSide;
  if (!pointerInside.value && !focusInside.value) return;
  if (isFindKeyEvent(event)) {
    const target = event.target as HTMLElement | null;
    if (target && panelEl.value?.contains(target)) return;
    event.preventDefault();
    event.stopPropagation();
    void toolbarRef.value?.openJump(true);
  }
}

const emptyCopy = computed(() => {
  const base = effectiveBaseRef(viewKey.value) ?? 'main';
  switch (scope.value) {
    case 'turn':
      return [t('diff.emptyTurnTitle'), t('diff.emptyTurnDesc')];
    case 'staged':
      return [t('diff.emptyStagedTitle'), t('diff.emptyStagedDesc')];
    case 'unstaged':
      return [t('diff.emptyUnstagedTitle'), t('diff.emptyUnstagedDesc')];
    case 'commit':
      return [t('diff.emptyCommitTitle'), t('diff.emptyCommitDesc')];
    case 'branch':
      return [t('diff.emptyBranchTitle'), t('diff.emptyBranchDesc', { base })];
    default:
      return [t('diff.emptyUncommittedTitle'), t('diff.emptyUncommittedDesc')];
  }
});

const stagedFilesCount = computed(() =>
  (gitStatus.value?.files ?? []).filter((f) => f.indexStatus !== 'unchanged' && f.indexStatus !== 'untracked').length,
);
const branchCommits = computed(() => {
  const revision = scope.value === 'branch' ? view.value?.revision ?? null : null;
  return countBranchCommits(gitStatus.value, effectiveBaseRef(viewKey.value), revision);
});
const branchFooter = computed(() => {
  const base = effectiveBaseRef(viewKey.value) ?? 'main';
  const commits = branchCommits.value;
  return commits === null
    ? t('diff.branchFooterNoCount', { base })
    : t('diff.branchFooter', { commits: formatCommitCount(commits, t), base });
});
const stagingScope = computed(() => {
  const current = scope.value;
  return current === 'uncommitted' || current === 'staged' || current === 'unstaged' ? current : null;
});
const showDock = computed(() =>
  files.value.length > 0 &&
  (scope.value === 'uncommitted' || scope.value === 'unstaged' || scope.value === 'turn' || scope.value === 'branch'),
);
const selectedCommit = computed(() => {
  const sha = view.value?.commitSha;
  if (!sha) return undefined;
  return view.value?.revision?.commit ?? gitStatus.value?.commits?.find((c) => c.sha === sha);
});
const repoWebUrl = computed(() => {
  const url = gitStatus.value?.pullRequest?.url;
  if (!url) return undefined;
  return url.replace(/\/pull\/\d+.*$/, '');
});

onMounted(() => {
  if (typeof window !== 'undefined') {
    window.addEventListener('keydown', onWindowKeydown, true);
    window.addEventListener('focus', probeNow);
  }
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibilityChange);
  startProbing();
  const width = panelEl.value?.clientWidth ?? 0;
  if (width > 0) panelWidth.value = width;
  if (typeof ResizeObserver !== 'undefined' && panelEl.value) {
    resizeObserver = new ResizeObserver((entries) => {
      const width = entries[entries.length - 1]?.contentRect.width;
      if (width !== undefined && width > 0) panelWidth.value = width;
    });
    resizeObserver.observe(panelEl.value);
  }
  void nextTick(() => {
    settled = true;
    if (!props.sessionId || !panelEl.value || !listEl.value) return;
    listEl.value.scrollTop = store.scrollTopOf(viewKey.value);
    restoreScroll(panelEl.value, panelState.value.scrollMarks);
    followScroll = currentPath.value === null;
    measureViewportFromDom();
    revealRequestedFile();
  });
});
onActivated(() => {
  panelActive.value = true;
  startProbing();
  probeNow();
  scheduleViewportMeasure();
});
onDeactivated(() => {
  panelActive.value = false;
  stopProbing();
});
onBeforeUnmount(() => {
  if (props.sessionId && listEl.value) store.setScrollTop(viewKey.value, listEl.value.scrollTop);
  if (props.sessionId && panelEl.value) panelState.value.scrollMarks = captureScroll(panelEl.value);
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', onWindowKeydown, true);
    window.removeEventListener('focus', probeNow);
  }
  if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibilityChange);
  setRefreshed(false);
  stopProbing();
  resizeObserver?.disconnect();
  listResizeObserver?.disconnect();
  if (typeof document !== 'undefined') document.removeEventListener('mousedown', onDocMousedownForTree, true);
  if (scrollRaf) cancelAnimationFrame(scrollRaf);
});
</script>

<template>
  <div
    ref="panelEl"
    class="cp"
    tabindex="-1"
    @keydown="onKeydown"
    @mouseenter="pointerInside = true"
    @mouseleave="pointerInside = false"
    @focusin="focusInside = true"
    @focusout="focusInside = false"
    @compositionstart="onCompositionStart"
    @compositionend="onCompositionEnd"
    @contextmenu="openFileContextMenu($event, root ?? cwd)"
    @copy="onListCopy"
  >
    <ChangesHeader
      :scope="scope"
      :commit-sha="view?.commitSha ?? null"
      :base-ref="view?.baseRef ?? null"
      :base-missing="missingBase !== null"
      :files="files"
      :git-status="gitStatus"
      :loading="view?.loading === true"
      :unread="unread"
      :roots="roots"
      :cwd="cwd"
      :root="root"
      @open-scope-menu="openScopeMenu"
      @open-base-menu="openBaseMenu"
      @select-root="emit('selectRoot', $event)"
      @open-pull-request="openExternalUrl"
    />
    <ChangesToolbar
      ref="toolbarRef"
      :files="files"
      :prefs="prefs"
      :refreshing="refreshRequested && view?.refreshing === true"
      :refreshed="refreshed"
      :any-expanded="anyExpanded"
      :compact="compactToolbar"
      :effective-layout="effectiveLayout"
      :tree-visible="treeVisible && files.length > 0"
      @jump-to="scrollToFile"
      @refresh="onRefresh"
      @update-prefs="updatePrefs"
      @toggle-collapse-all="toggleCollapseAll"
      @toggle-tree="toggleTree"
    />

    <Transition v-bind="bannerSlide">
      <div v-if="updateError && gitStatus" class="cp-banner is-error" role="alert">
        <Icon class="cp-banner-icon" name="alert-triangle" size="sm" />
        <span class="cp-banner-text">
          <span>{{ t('diff.updateFailed') }}</span>
          <span class="cp-banner-reason cp-text" :data-tip="updateError.full" data-tip-when="cut">{{ updateError.reason }}</span>
        </span>
        <Button variant="secondary" size="xs" @click="onRefresh">{{ t('diff.retry') }}</Button>
      </div>
    </Transition>

    <ChangesCommentBox
      v-if="openComment?.lost"
      class="cp-lost-comment"
      :file-name="baseOfPath(openComment.path)"
      :line="openComment.target.line"
      :deleted="openComment.target.side === 'old'"
      :range="openComment.pick.covered.length > 1 ? rangeLabel(openComment.pick, t) : undefined"
      :lost-code="openCommentCode"
      :draft="commentDraft"
      @update-draft="commentDraft = $event"
      @submit="submitComment"
      @cancel="setComment(null)"
    />

    <div class="cp-body" data-panel-content>
      <EmptyState
        v-if="view?.error && !gitStatus"
        class="cp-empty"
        :title="view.gitMissing ? t('diff.notGitRepo') : t('diff.statusFailed')"
        :hint="view.error"
      >
        <Button v-if="!view.gitMissing" variant="secondary" size="sm" @click="onRefresh">{{ t('diff.retry') }}</Button>
      </EmptyState>
      <EmptyState v-else-if="view?.loading && !gitStatus" class="cp-empty" :title="t('diff.loading')">
        <template #icon><Spinner size="md" /></template>
      </EmptyState>
      <template v-else>
        <div ref="listEl" class="cp-list" :class="{ 'has-tree-overlay': treeOverlayOpen && files.length > 0 }" @scroll.passive="onListScroll" @wheel.passive="onUserScroll" @touchstart.passive="onUserScroll" @pointerdown.passive="onUserScroll" @keydown="onUserScroll" @mousedown.capture="onListMousedown">
          <ChangesCommitMeta
            v-if="scope === 'commit' && selectedCommit"
            v-model:expanded="panelState.commitExpanded"
            :commit="selectedCommit"
            :repo-url="repoWebUrl"
            @select-commit="onSelectCommit"
          />
          <EmptyState v-if="missingBase !== null" class="cp-empty" :title="t('diff.baseGoneTitle', { ref: missingBase })" :hint="t('diff.baseGoneDesc')">
            <Button class="cp-choose-base" variant="secondary" size="sm" @click="openBaseMenu">{{ t('diff.chooseBase') }}</Button>
          </EmptyState>
          <EmptyState v-else-if="files.length === 0" class="cp-empty" :title="emptyCopy[0]" :hint="emptyCopy[1]" />
          <template v-else>
            <template v-for="section in sections" :key="section.key">
              <div v-if="section.label" class="cp-group" :data-tip="section.label" data-tip-when="cut"><span class="cp-group-name">{{ section.label }}</span></div>
              <ChangesFileCard
                v-for="file in section.files"
                :key="file.path"
                :file="file"
                :expanded="!store.isFileCollapsed(viewKey, file.path)"
                :diff="diffFor(file.path)"
                :layout="effectiveLayout"
                :wrap="prefs.wrap"
                :word-highlight="prefs.wordHighlight"
                :hide-whitespace="prefs.hideWhitespace"
                :staging-scope="stagingScope"
                :fixed-context="olderHost"
                :current="currentPath === file.path"
                :revealed="store.revealedLinesOf(cardDiffKey(file.path))"
                :shows-previous-base="store.previousDiffKeyOf(viewKey, file.path) !== undefined"
                :comment-target="commentOnFile(file.path)?.target"
                :comment-pick="commentOnFile(file.path)?.pick"
                :comment-draft="commentDraft"
                @toggle="toggleFile(file)"
                @load-diff="requestFileDiff(file)"
                @open-tab="emit('openFileTab', absPathOf(file.sourcePath ?? file.path))"
                @more="openFileMenu(file, $event)"
                @reveal-lines="(range, contextLines) => revealLines(file, range, contextLines)"
                @start-comment="onStartComment(file, $event)"
                @start-range-comment="onStartRangeComment(file, $event)"
                @preview-range="(pick, byKeyboard) => onPreviewRange(file, pick, byKeyboard)"
                @update-comment-draft="commentDraft = $event"
                @submit-comment="submitComment"
                @cancel-comment="setComment(null)"
              />
            </template>
          </template>
        </div>
        <Transition v-bind="treeSlide">
          <div
            v-if="treeVisible && files.length > 0"
            ref="treeFrameRef"
            class="cp-tree-frame"
            :class="{ 'is-overlay': !treeDocked }"
          >
            <FileTreeSidebarFrame class="cp-tree-side" position="right" @update:width="treeWidth = $event">
              <ChangesFileTree
                ref="treeRef"
                :files="files"
                :current-path="currentPath"
                v-model:filter="panelState.treeFilter"
                :collapsed-dirs="panelState.collapsedDirs"
                @select="onTreeSelect"
                @toggle-dir="onToggleDir"
              />
            </FileTreeSidebarFrame>
          </div>
        </Transition>
      </template>
    </div>

    <div v-if="showDock" class="cp-dock">
      <template v-if="scope === 'uncommitted' || scope === 'unstaged'">
        <b>{{ t(files.length === 1 ? 'diff.fileCountOne' : 'diff.fileCountOther', { number: files.length }) }}</b>
        <span v-if="scope === 'uncommitted' && stagedFilesCount > 0"> · {{ t('diff.stagedCountSuffix', { number: stagedFilesCount }) }}</span>
      </template>
      <template v-else-if="scope === 'turn'">
        <b>{{ view?.turnNumber ? t('diff.turnLabel', { number: view.turnNumber }) : t('diff.scopeTurn') }}</b>
        <span> · {{ t('diff.turnSource') }}</span>
      </template>
      <template v-else-if="scope === 'branch'">
        <span>{{ branchFooter }}</span>
      </template>
    </div>

    <Transition name="ui-menu-pop">
      <ChangesScopeMenu
        v-if="scopeMenu.open.value"
        ref="scopeMenuRef"
        mode="scope"
        :older-host="olderHost"
        class="ui-menu-floating"
        :style="scopeMenu.menuStyle.value"
        :scope="scope"
        :commit-sha="view?.commitSha ?? null"
        :base-ref="effectiveBaseRef(viewKey) ?? null"
        :default-branch="gitStatus?.defaultBranch"
        :counts="scopeCounts"
        :commits="gitStatus?.commits ?? []"
        :refs="gitStatus?.refs ?? []"
        :branch-commits="branchCommits"
        @select-scope="onSelectScope"
        @select-commit="onSelectCommit"
      />
    </Transition>
    <Transition name="ui-menu-pop">
      <ChangesScopeMenu
        v-if="baseMenu.open.value"
        ref="baseMenuRef"
        mode="base"
        class="ui-menu-floating"
        :style="baseMenu.menuStyle.value"
        :scope="scope"
        :commit-sha="view?.commitSha ?? null"
        :base-ref="effectiveBaseRef(viewKey) ?? null"
        :default-branch="gitStatus?.defaultBranch"
        :counts="scopeCounts"
        :commits="gitStatus?.commits ?? []"
        :refs="gitStatus?.refs ?? []"
        :branch-commits="branchCommits"
        :check-base="checkBaseRef"
        @select-base="onSelectBase"
      />
    </Transition>

    <Transition name="ui-menu-pop">
      <Menu
        v-if="fileMenu.open.value && fileMenuTarget"
        ref="fileMenuRef"
        class="ui-menu-floating cp-file-menu"
        :style="fileMenu.menuStyle.value"
        @click.stop
        @keydown="onFileMenuKeydown"
      >
        <MenuItem class="cp-copy-path" @click="copyPath(fileMenuTarget.path)">
          <Icon :name="pathCopy === 'copied' ? 'check' : 'copy'" size="sm" />
          {{ copyPathLabel }}
        </MenuItem>
        <template v-if="editorCatalog.length > 0">
          <MenuItem separator />
          <div class="cp-mh">{{ t('diff.openIn') }}</div>
          <MenuItem v-for="app in editorCatalog" :key="app.id" @click="openInApp(fileMenuTarget, app.id)">
            <img v-if="openInService?.icon(app.id)" class="cp-app-icon" :src="openInService?.icon(app.id)" alt="" />
            <Icon v-else name="external-link" size="sm" />
            <span class="cp-app-label">{{ app.label }}</span>
          </MenuItem>
        </template>
      </Menu>
    </Transition>
    <span class="cp-sr-only" role="status">{{ pickedLines }}</span>
    <ChangesTip :root="panelEl" />
  </div>
</template>

<style src="./changesMenu.css"></style>

<style scoped>
.cp {
  container-type: inline-size;
  position: relative;
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  background: var(--color-bg);
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: var(--text-sm);
  outline: none;
  overflow: hidden;
}
.cp-banner {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: 6px var(--space-3);
  border-bottom: 1px solid var(--color-line);
  background: var(--color-surface);
  color: var(--color-text);
  font-size: var(--text-xs);
  flex: none;
}
.cp-banner-icon {
  flex: none;
  color: var(--color-warning);
}
.cp-banner-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.cp-banner-reason {
  overflow: hidden;
  color: var(--color-text-muted);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cp-lost-comment {
  flex: none;
}
.cp-body {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  container-type: inline-size;
  --cp-tree-overlay-w: min(260px, 82cqw);
}
.cp-tree-frame {
  flex: none;
  height: 100%;
}
.cp-tree-side {
  max-width: 45cqw;
}
.cp-tree-side > :deep(.fts-frame-resize) {
  left: 0;
}
.cp-tree-frame.is-overlay {
  position: absolute;
  top: 0;
  right: 0;
  z-index: 12;
  width: var(--cp-tree-overlay-w);
  box-shadow: var(--shadow-menu);
}
.cp-tree-frame.is-overlay > .cp-tree-side {
  width: 100% !important;
  max-width: none;
}
.cp-list {
  position: relative;
  flex: 1;
  min-width: 0;
  overflow: auto;
  padding-bottom: max(12px, var(--pfc-host-h, 0px));
}
.cp-list > :first-child {
  margin-top: var(--space-3);
}
/* The tree covers the commit card; its details wrap beside the tree so the buttons stay in reach. */
.cp-list.has-tree-overlay :deep(.ccm.is-open .ccm-sub) {
  padding-right: calc(var(--cp-tree-overlay-w) - var(--space-3));
  white-space: nowrap;
}
.cp-list.has-tree-overlay :deep(.ccm.is-open .ccm-hx) {
  overflow: hidden;
  text-overflow: ellipsis;
}
.cp-list.has-tree-overlay :deep(.ccm.is-open .ccm-parent) {
  white-space: normal;
}
@container (max-width: 400px) {
  .cp-list.has-tree-overlay :deep(.ccm.is-open .ccm-sub) {
    margin-left: 0;
  }
  .cp-list.has-tree-overlay :deep(.ccm.is-open .ccm-sha) {
    flex-wrap: wrap;
  }
}
.cp-group {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: var(--space-3);
  padding: 0 var(--space-3) var(--space-1-5);
  border-bottom: 1px solid var(--color-line);
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
}
.cfc + .cp-group {
  padding-top: var(--space-2);
}
.cp-group-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cp-empty {
  flex: 1;
  min-height: 200px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 40px 24px;
  text-align: center;
  color: var(--color-text-muted);
}

.cp-dock {
  border-top: 1px solid var(--color-line);
  background: var(--color-surface);
  padding: 8px 12px;
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  flex: none;
}
.cp-dock b {
  color: var(--color-text);
  font-weight: var(--weight-medium);
}
.cp-file-menu {
  min-width: 200px;
  max-height: calc(100vh - 16px);
  overflow-y: auto;
}
.cp-file-menu > * {
  flex: none;
}
.cp-choose-base {
  margin-top: var(--space-1);
}
.cp-app-icon {
  width: 16px;
  height: 16px;
  flex: none;
  border-radius: var(--radius-xs);
}
.cp-app-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
