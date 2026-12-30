<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon, IconButton, isImeKeyEvent, Spinner } from '../../ui';
import type { ChatTurn } from '../../types';
import {
  clearSearchHighlights,
  collectMatchRanges,
  compileSearchQuery,
  countCompiledMatches,
  MAX_MATCHES,
  setSearchHighlights,
  TRANSCRIPT_SEARCH_DEBOUNCE_MS,
  type CompiledSearchSegments,
} from '../../core/lib';
import { track } from '../../lib/track';

const props = withDefaults(
  defineProps<{
    pane: HTMLElement | null;
    reveal: (range: Range, options?: { smooth?: boolean }) => void;
    sessionId?: string;
    turns?: readonly ChatTurn[];
    revealTurn?: (turnId: string) => Promise<HTMLElement | null>;
    releaseTurn?: () => void;
    getTurnSearchIndex?: (turn: ChatTurn, index: number) => CompiledSearchSegments | null;
    getTurnSearchSignature?: (turn: ChatTurn, index: number) => string | null;
    mobile?: boolean;
  }>(),
  {
    mobile: false,
    sessionId: undefined,
    turns: undefined,
    revealTurn: undefined,
    releaseTurn: undefined,
    getTurnSearchIndex: undefined,
    getTurnSearchSignature: undefined,
  },
);
const emit = defineEmits<{ close: [] }>();

const { t } = useI18n();

const SEARCH_DEBOUNCE_MS = TRANSCRIPT_SEARCH_DEBOUNCE_MS;
const MUTATION_DEBOUNCE_MS = 400;
const STREAM_REFRESH_MAX_WAIT_MS = 1500;
const SCROLL_REFRESH_DEBOUNCE_MS = 120;

type MatchGroup =
  | {
      kind: 'dom';
      id: string;
      el: Element;
      ranges: Range[];
      count: number;
    }
  | {
      kind: 'turn';
      id: string;
      turnIndex: number;
      el: HTMLElement | null;
      ranges: Range[] | null;
      count: number;
      source: 'dom' | 'model';
    };

interface MatchAnchor {
  kind: 'dom' | 'turn';
  groupId: string;
  localIndex: number;
  node: Node | null;
  offset: number;
}

const query = ref('');
const searching = ref(false);
const total = ref(0);
const current = ref(0);
const inputRef = ref<HTMLInputElement | null>(null);

const footerVisible = computed(() => query.value.trim() !== '' && !searching.value);
const truncated = ref(false);
const countLabel = computed(() => {
  if (total.value === 0) return t('conversation.search.noResults');
  const params = { current: current.value + 1, total: total.value };
  return truncated.value
    ? t('conversation.search.resultsCapped', params)
    : t('conversation.search.results', params);
});

let groups: MatchGroup[] = [];
let groupOffsets: number[] = [];
let activeQuery = '';
let navSeq = 0;
let navigatingTurn = false;
let disposed = false;

const domCountCache = new Map<string, { turn: ChatTurn; sig: string; count: number; truncated: boolean }>();
const unresolvedDomZeroTurns = new Set<string>();

let searchTimer: ReturnType<typeof setTimeout> | null = null;
let mutationTimer: ReturnType<typeof setTimeout> | null = null;
let observer: MutationObserver | null = null;
let paneResizeObserver: ResizeObserver | null = null;
let scrollRingTimer: ReturnType<typeof setTimeout> | null = null;
let deferredMountedRefreshFrame: number | null = null;
let immediateRefreshFrame: number | null = null;
let virtualMountRefreshFrame: number | null = null;
let lastAutoRefreshAt = 0;

function cancelImmediateRefresh(): void {
  if (immediateRefreshFrame !== null) {
    cancelAnimationFrame(immediateRefreshFrame);
    immediateRefreshFrame = null;
  }
}

function cancelVirtualMountRefresh(): void {
  if (virtualMountRefreshFrame !== null) {
    cancelAnimationFrame(virtualMountRefreshFrame);
    virtualMountRefreshFrame = null;
  }
}

function cancelDeferredMountedRefresh(): void {
  if (deferredMountedRefreshFrame !== null) {
    cancelAnimationFrame(deferredMountedRefreshFrame);
    deferredMountedRefreshFrame = null;
  }
}

function cancelPendingNavigation(release = true): void {
  navSeq += 1;
  navigatingTurn = false;
  cancelDeferredMountedRefresh();
  if (release) props.releaseTurn?.();
}

interface RingRect {
  top: string;
  left: string;
  width: string;
  height: string;
}
const ringRects = ref<RingRect[]>([]);

function rebuildOffsets(): void {
  const nextOffsets: number[] = [];
  let sum = 0;
  for (const group of groups) {
    nextOffsets.push(sum);
    sum += group.count;
  }
  groupOffsets = nextOffsets;
  total.value = sum;
}

function locateGlobal(globalIndex: number): { groupIndex: number; group: MatchGroup; localIndex: number } | null {
  if (globalIndex < 0 || globalIndex >= total.value || groups.length === 0) return null;
  let lo = 0;
  let hi = groupOffsets.length - 1;
  let ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (groupOffsets[mid]! <= globalIndex) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  const group = groups[ans]!;
  return { groupIndex: ans, group, localIndex: globalIndex - groupOffsets[ans]! };
}

function captureAnchor(): MatchAnchor | null {
  const loc = locateGlobal(current.value);
  if (loc === null) return null;
  const range = loc.group.ranges?.[loc.localIndex];
  return {
    kind: loc.group.kind,
    groupId: loc.group.id,
    localIndex: loc.localIndex,
    node: range?.startContainer ?? null,
    offset: range?.startOffset ?? 0,
  };
}

function isLiveRange(range: Range | undefined): range is Range {
  return range !== undefined && !range.collapsed && range.startContainer.isConnected;
}

function currentRange(): Range | undefined {
  const loc = locateGlobal(current.value);
  if (loc === null || loc.group.ranges === null) return undefined;
  const range = loc.group.ranges[loc.localIndex];
  return isLiveRange(range) ? range : undefined;
}

function syncHighlights(): void {
  const visible: Range[] = [];
  const loc = locateGlobal(current.value);
  let activeVisibleIndex = -1;
  for (let gi = 0; gi < groups.length; gi += 1) {
    const group = groups[gi]!;
    if (group.ranges === null) continue;
    for (let li = 0; li < group.ranges.length; li += 1) {
      const range = group.ranges[li]!;
      if (!isLiveRange(range)) continue;
      if (loc !== null && loc.groupIndex === gi && loc.localIndex === li) {
        activeVisibleIndex = visible.length;
      }
      visible.push(range);
    }
  }
  setSearchHighlights(visible, activeVisibleIndex);
}

function updateRings(): void {
  const pane = props.pane;
  const range = currentRange();
  if (!pane || range === undefined) {
    ringRects.value = [];
    return;
  }
  const paneRect = pane.getBoundingClientRect();
  const rects: RingRect[] = [];
  for (const rect of range.getClientRects()) {
    rects.push({
      top: `${rect.top - paneRect.top + pane.scrollTop}px`,
      left: `${rect.left - paneRect.left}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
    });
  }
  ringRects.value = rects;
}

function isOverlayChromeNode(node: Node | null): boolean {
  return node instanceof Element && node.closest('.tsearch-rings, .md-code-scrollbar, .md-table-actions') !== null;
}

function isIgnorableStyleOrClassTarget(target: Element, attributeName: string | null): boolean {
  if (attributeName !== 'style' && attributeName !== 'class') return false;
  if (target.matches('.transcript-space, .md-table-scroll-host, .md-code-scroll-host')) return true;
  if (attributeName === 'style' && target.classList.contains('transcript-list')) return true;
  return target.closest('.md-code-scrollbar, .md-table-actions') !== null;
}

function isVirtualizedListMutation(mutation: MutationRecord): boolean {
  if (
    mutation.type !== 'childList' ||
    props.turns === undefined ||
    props.getTurnSearchIndex === undefined ||
    !(mutation.target instanceof Element) ||
    !mutation.target.classList.contains('transcript-list')
  ) {
    return false;
  }
  const nodes = [...mutation.addedNodes, ...mutation.removedNodes];
  return (
    nodes.length > 0 &&
    nodes.every(
      (node) =>
        node.nodeType === Node.COMMENT_NODE ||
        (node instanceof Element &&
          (node.hasAttribute('data-row-key') || node.classList.contains('transcript-space'))),
    )
  );
}

function hasAddedVirtualizedRow(mutation: MutationRecord): boolean {
  if (!isVirtualizedListMutation(mutation)) return false;
  for (const node of mutation.addedNodes) {
    if (node instanceof Element && node.hasAttribute('data-row-key')) return true;
  }
  return false;
}

function isIgnorableMutation(mutation: MutationRecord, pane: HTMLElement | null): boolean {
  if (mutation.type === 'attributes') {
    if (mutation.target === pane) return true;
    if (mutation.target instanceof Element && isIgnorableStyleOrClassTarget(mutation.target, mutation.attributeName)) {
      return true;
    }
    return isRingOverlayMutation(mutation);
  }
  if (isVirtualizedListMutation(mutation)) return true;
  if (mutation.type === 'childList') {
    if (isOverlayChromeNode(mutation.target)) return true;
    const nodes = [...mutation.addedNodes, ...mutation.removedNodes];
    if (nodes.length > 0 && nodes.every(isOverlayChromeNode)) return true;
  }
  return isRingOverlayMutation(mutation);
}

function isEnhancementReadyMutation(mutation: MutationRecord): boolean {
  if (mutation.type !== 'attributes' || !(mutation.target instanceof Element)) return false;
  if (mutation.attributeName === 'data-markstream-enhancement-state') {
    return mutation.target.getAttribute('data-markstream-enhancement-state') === 'ready';
  }
  if (mutation.attributeName === 'data-markstream-host-hidden') {
    return mutation.target.getAttribute('data-markstream-host-hidden') !== 'true';
  }
  return false;
}

function hasDisconnectedActiveRange(): boolean {
  const loc = locateGlobal(current.value);
  if (loc === null || loc.group.ranges === null) return false;
  const range = loc.group.ranges[loc.localIndex];
  return range !== undefined && !isLiveRange(range);
}

function isRingOverlayMutation(mutation: MutationRecord): boolean {
  const isOurs = (node: Node | null): boolean =>
    node instanceof Element &&
    (node.classList.contains('tsearch-rings') || node.closest('.tsearch-rings') !== null);
  if (isOurs(mutation.target)) return true;
  if (mutation.type === 'childList') {
    const nodes = [...mutation.addedNodes, ...mutation.removedNodes];
    if (nodes.length > 0 && nodes.every(isOurs)) return true;
  }
  return false;
}

function transcriptRoot(): Element | null {
  return props.pane?.querySelector('.chat') ?? null;
}

function mountedTurnRows(listEl: Element): Map<string, HTMLElement> {
  const map = new Map<string, HTMLElement>();
  for (const child of listEl.children) {
    if (child instanceof HTMLElement) {
      const key = child.getAttribute('data-row-key');
      if (key !== null) map.set(key, child);
    }
  }
  return map;
}

function hasPendingEnhancement(rowEl: HTMLElement): boolean {
  return (
    rowEl.querySelector(
      '[data-markstream-enhancement-state="pending"], [data-markstream-host-hidden="true"]',
    ) !== null
  );
}

function recordTurnDomCount(
  turn: ChatTurn,
  turnIndex: number,
  rowEl: HTMLElement,
  count: number,
  allowZeroCache: boolean,
): void {
  const sig = props.getTurnSearchSignature?.(turn, turnIndex) ?? null;
  if (count > 0) {
    unresolvedDomZeroTurns.delete(turn.id);
    if (sig !== null) {
      domCountCache.set(turn.id, { turn, sig, count, truncated: false });
    }
    return;
  }
  if (hasPendingEnhancement(rowEl)) {
    domCountCache.delete(turn.id);
    return;
  }
  if (!allowZeroCache) {
    unresolvedDomZeroTurns.add(turn.id);
    domCountCache.delete(turn.id);
    return;
  }
  unresolvedDomZeroTurns.delete(turn.id);
  if (sig !== null) {
    domCountCache.set(turn.id, { turn, sig, count: 0, truncated: false });
  }
}

function cachedTurnDomCount(turn: ChatTurn, turnIndex: number): number | null {
  const cachedDom = domCountCache.get(turn.id);
  if (cachedDom === undefined || cachedDom.turn !== turn || cachedDom.truncated) return null;
  const sig = props.getTurnSearchSignature?.(turn, turnIndex) ?? null;
  return sig !== null && cachedDom.sig === sig ? cachedDom.count : null;
}

function collectTurnDomRanges(
  turnId: string,
  turnIndex: number,
  rowEl: HTMLElement,
  q: string,
  budget: number,
  allowZeroCache = true,
): { ranges: Range[]; truncated: boolean } {
  const res = budget > 0 ? collectMatchRanges(rowEl, q, budget) : { ranges: [], truncated: true };
  const turnObj = props.turns?.[turnIndex];
  if (turnObj && turnObj.id === turnId && !res.truncated) {
    recordTurnDomCount(turnObj, turnIndex, rowEl, res.ranges.length, allowZeroCache);
  }
  return res;
}

function refreshMountedTurnRanges(): void {
  const root = transcriptRoot();
  if (!root || activeQuery === '' || groups.length === 0) return;
  const listEl = root.querySelector(':scope > .transcript-list');
  if (!listEl) return;
  const mounted = mountedTurnRows(listEl);
  let countsChanged = false;
  let totalBefore = total.value;
  const anchor = captureAnchor();
  for (const group of groups) {
    if (group.kind !== 'turn') continue;
    const rowEl = mounted.get(group.id) ?? null;
    if (rowEl === null) {
      group.el = null;
      group.ranges = null;
      continue;
    }
    if (
      group.el === rowEl &&
      group.ranges !== null &&
      group.ranges.every(isLiveRange)
    ) {
      continue;
    }
    const budget = Math.max(0, MAX_MATCHES - (totalBefore - group.count));
    const wasUnmountedWithMatches = group.el === null && group.count > 0;
    const res = collectTurnDomRanges(
      group.id,
      group.turnIndex,
      rowEl,
      activeQuery,
      budget,
      !wasUnmountedWithMatches,
    );
    group.el = rowEl;
    group.ranges = res.ranges;
    group.source = 'dom';
    if (res.truncated) truncated.value = true;
    if (group.count !== res.ranges.length) {
      totalBefore += res.ranges.length - group.count;
      group.count = res.ranges.length;
      countsChanged = true;
    }
  }
  if (unresolvedDomZeroTurns.size > 0 && props.turns) {
    let needsSearch = false;
    for (const turnId of unresolvedDomZeroTurns) {
      const rowEl = mounted.get(turnId);
      if (!rowEl || hasPendingEnhancement(rowEl)) continue;
      const turnIndex = props.turns.findIndex((t) => t.id === turnId);
      if (turnIndex === -1) {
        unresolvedDomZeroTurns.delete(turnId);
        continue;
      }
      const turnObj = props.turns[turnIndex]!;
      const probe = collectMatchRanges(rowEl, activeQuery, 1);
      if (probe.ranges.length > 0) {
        unresolvedDomZeroTurns.delete(turnId);
        needsSearch = true;
      } else {
        recordTurnDomCount(turnObj, turnIndex, rowEl, 0, true);
      }
    }
    if (needsSearch) scheduleImmediateRefresh();
  }
  if (countsChanged) {
    groups = groups.filter((g) => g.count > 0);
    rebuildOffsets();
    if (total.value === 0) {
      current.value = 0;
    } else if (anchor !== null) {
      const kept = restoreAnchorIndex(anchor);
      current.value = kept >= 0 ? kept : Math.min(current.value, total.value - 1);
    }
  }
}

function refreshMountedHighlightsAndRings(): void {
  if (activeQuery !== '' && groups.length > 0 && !navigatingTurn) {
    refreshMountedTurnRanges();
    syncHighlights();
  }
  updateRings();
}

function scheduleMountedRangeRefresh(): void {
  if (disposed || activeQuery === '' || groups.length === 0 || navigatingTurn || scrollRingTimer !== null) {
    return;
  }
  if (virtualMountRefreshFrame !== null) return;
  const run = (): void => {
    virtualMountRefreshFrame = null;
    if (disposed || searchTimer !== null || scrollRingTimer !== null) return;
    refreshMountedHighlightsAndRings();
  };
  if (typeof requestAnimationFrame === 'function') {
    virtualMountRefreshFrame = requestAnimationFrame(run);
  } else {
    run();
  }
}

function onPaneScroll(): void {
  if (activeQuery === '' && ringRects.value.length === 0) return;
  if (scrollRingTimer !== null) clearTimeout(scrollRingTimer);
  scrollRingTimer = setTimeout(() => {
    scrollRingTimer = null;
    refreshMountedHighlightsAndRings();
  }, SCROLL_REFRESH_DEBOUNCE_MS);
}

function onQueryInput(): void {
  if (searchTimer !== null) {
    clearTimeout(searchTimer);
    searchTimer = null;
  }
  if (query.value.trim() === '') {
    searching.value = false;
    runSearch();
    return;
  }
  searching.value = true;
  searchTimer = setTimeout(runSearch, SEARCH_DEBOUNCE_MS);
}

function resultCountBucket(count: number): '0' | '1-10' | '11-50' | '50+' {
  if (count === 0) return '0';
  if (count <= 10) return '1-10';
  if (count <= 50) return '11-50';
  return '50+';
}

function restoreAnchorIndex(anchor: MatchAnchor | null): number {
  if (anchor === null) return -1;
  if (anchor.node !== null) {
    for (let gi = 0; gi < groups.length; gi += 1) {
      const group = groups[gi]!;
      if (group.ranges === null) continue;
      for (let li = 0; li < group.ranges.length; li += 1) {
        const r = group.ranges[li]!;
        if (r.startContainer === anchor.node && r.startOffset === anchor.offset) {
          return groupOffsets[gi]! + li;
        }
      }
    }
  }
  for (let gi = 0; gi < groups.length; gi += 1) {
    const group = groups[gi]!;
    if (group.kind === anchor.kind && group.id === anchor.groupId && group.count > 0) {
      return groupOffsets[gi]! + Math.min(anchor.localIndex, group.count - 1);
    }
  }
  return -1;
}

function firstMatchInView(mountedRowBounds: readonly { turnIndex: number; top: number }[]): number {
  const paneTop = props.pane?.getBoundingClientRect().top ?? 0;

  const isUnmountedTurnAboveViewport = (turnIndex: number): boolean => {
    for (const row of mountedRowBounds) {
      if (row.turnIndex > turnIndex) {
        return row.top <= paneTop;
      }
    }
    return false;
  };

  for (let gi = 0; gi < groups.length; gi += 1) {
    const group = groups[gi]!;
    if (group.ranges !== null) {
      for (let li = 0; li < group.ranges.length; li += 1) {
        const rects = group.ranges[li]!.getClientRects();
        const last = rects[rects.length - 1];
        if (last !== undefined && last.bottom >= paneTop) {
          return groupOffsets[gi]! + li;
        }
      }
    } else if (group.kind === 'turn' && !isUnmountedTurnAboveViewport(group.turnIndex)) {
      return groupOffsets[gi]!;
    }
  }
  return 0;
}

function collectGroups(root: Element, q: string): {
  nextGroups: MatchGroup[];
  isTruncated: boolean;
  mountedRowBounds: { turnIndex: number; top: number }[];
} {
  const listEl = root.querySelector(':scope > .transcript-list');
  const turns = props.turns;
  const getTurnIndex = props.getTurnSearchIndex;

  if (listEl === null || turns === undefined || getTurnIndex === undefined) {
    const result = collectMatchRanges(root, q, MAX_MATCHES);
    const nextGroups: MatchGroup[] =
      result.ranges.length > 0
        ? [{ kind: 'dom', id: 'root', el: root, ranges: result.ranges, count: result.ranges.length }]
        : [];
    return { nextGroups, isTruncated: result.truncated, mountedRowBounds: [] };
  }

  const compiledQuery = compileSearchQuery(q);
  if (compiledQuery === null) {
    return { nextGroups: [], isTruncated: false, mountedRowBounds: [] };
  }

  const mounted = mountedTurnRows(listEl);
  const mountedRowBounds: { turnIndex: number; top: number }[] = [];
  const nextGroups: MatchGroup[] = [];
  const prevUnmountedWithMatches = new Set<string>();
  for (const group of groups) {
    if (group.kind === 'turn' && group.el === null && group.count > 0) {
      prevUnmountedWithMatches.add(group.id);
    }
  }
  let remaining = MAX_MATCHES;
  let isTruncated = false;

  const scanDomChild = (child: Element, id: string): void => {
    if (isTruncated) return;
    if (remaining <= 0) {
      if (collectMatchRanges(child, q, 1).ranges.length > 0) isTruncated = true;
      return;
    }
    const result = collectMatchRanges(child, q, remaining);
    if (result.ranges.length > 0) {
      nextGroups.push({
        kind: 'dom',
        id,
        el: child,
        ranges: result.ranges,
        count: result.ranges.length,
      });
      remaining -= result.ranges.length;
    }
    if (result.truncated) isTruncated = true;
  };

  const children = [...root.children];
  const listPos = children.indexOf(listEl);

  for (let ci = 0; ci < listPos; ci += 1) {
    scanDomChild(children[ci]!, `pre:${ci}`);
  }

  for (let ti = 0; ti < turns.length; ti += 1) {
    const turn = turns[ti]!;
    const rowEl = mounted.get(turn.id) ?? null;
    if (rowEl !== null) {
      mountedRowBounds.push({ turnIndex: ti, top: rowEl.getBoundingClientRect().top });
    }
    if (isTruncated) continue;

    if (remaining <= 0) {
      if (rowEl !== null) {
        if (collectMatchRanges(rowEl, q, 1).ranges.length > 0) isTruncated = true;
        continue;
      }
      const cachedCount = cachedTurnDomCount(turn, ti);
      if (cachedCount !== null) {
        if (cachedCount > 0) isTruncated = true;
        continue;
      }
      const compiled = getTurnIndex(turn, ti);
      if (compiled !== null && countCompiledMatches(compiled, compiledQuery, 1).count > 0) {
        isTruncated = true;
      }
      continue;
    }

    if (rowEl !== null) {
      const result = collectMatchRanges(rowEl, q, remaining);
      if (!result.truncated) {
        recordTurnDomCount(turn, ti, rowEl, result.ranges.length, !prevUnmountedWithMatches.has(turn.id));
      }
      if (result.ranges.length > 0) {
        nextGroups.push({
          kind: 'turn',
          id: turn.id,
          turnIndex: ti,
          el: rowEl,
          ranges: result.ranges,
          count: result.ranges.length,
          source: 'dom',
        });
        remaining -= result.ranges.length;
      }
      if (result.truncated) isTruncated = true;
      continue;
    }

    const cachedCount = cachedTurnDomCount(turn, ti);
    if (cachedCount !== null) {
      if (cachedCount > 0) {
        if (cachedCount > remaining) {
          nextGroups.push({
            kind: 'turn',
            id: turn.id,
            turnIndex: ti,
            el: null,
            ranges: null,
            count: remaining,
            source: 'dom',
          });
          remaining = 0;
          isTruncated = true;
        } else {
          nextGroups.push({
            kind: 'turn',
            id: turn.id,
            turnIndex: ti,
            el: null,
            ranges: null,
            count: cachedCount,
            source: 'dom',
          });
          remaining -= cachedCount;
        }
      }
      continue;
    }

    const compiled = getTurnIndex(turn, ti);
    if (compiled === null) continue;
    const result = countCompiledMatches(compiled, compiledQuery, remaining);
    if (result.count > 0) {
      nextGroups.push({
        kind: 'turn',
        id: turn.id,
        turnIndex: ti,
        el: null,
        ranges: null,
        count: result.count,
        source: 'model',
      });
      remaining -= result.count;
    }
    if (result.truncated) isTruncated = true;
  }

  for (let ci = listPos + 1; ci < children.length; ci += 1) {
    scanDomChild(children[ci]!, `post:${ci}`);
  }

  return { nextGroups, isTruncated, mountedRowBounds };
}

function runSearch(reveal: 'first' | 'backward' | false = 'first'): void {
  if (searchTimer !== null) {
    clearTimeout(searchTimer);
    searchTimer = null;
  }
  cancelImmediateRefresh();
  cancelVirtualMountRefresh();
  searching.value = false;
  const root = transcriptRoot();
  const q = query.value.trim();
  if (q !== activeQuery) {
    domCountCache.clear();
    unresolvedDomZeroTurns.clear();
    activeQuery = q;
  }
  if (reveal !== false) {
    cancelPendingNavigation(true);
    lastAutoRefreshAt = Date.now();
  }
  if (q === '' || root === null) {
    cancelPendingNavigation(true);
    groups = [];
    groupOffsets = [];
    total.value = 0;
    truncated.value = false;
    current.value = 0;
    clearSearchHighlights();
    updateRings();
    return;
  }
  const anchor = reveal === false ? captureAnchor() : null;
  const { nextGroups, isTruncated, mountedRowBounds } = collectGroups(root, q);
  groups = nextGroups;
  truncated.value = isTruncated;
  rebuildOffsets();

  if (reveal !== false) {
    track('search_executed', {
      scope: 'current_session',
      result_count_bucket: resultCountBucket(total.value),
    });
  }
  if (total.value === 0) {
    current.value = 0;
    props.releaseTurn?.();
    setSearchHighlights([], 0);
    updateRings();
    return;
  }
  if (reveal !== false) {
    const first = firstMatchInView(mountedRowBounds);
    current.value = reveal === 'backward' ? (first - 1 + total.value) % total.value : first;
    void revealMatch(reveal === 'backward' ? -1 : 1);
    return;
  }
  const kept = restoreAnchorIndex(anchor);
  current.value = kept >= 0 ? kept : firstMatchInView(mountedRowBounds);
  syncHighlights();
  updateRings();
}

function scanAndSelectMountedGroup(
  groupIndex: number,
  targetLocalIndex: number,
  rowEl: HTMLElement,
  q: string,
  direction: 1 | -1,
): Range | null {
  const group = groups[groupIndex];
  if (!group || group.kind !== 'turn') return null;

  const prevCount = group.count;
  const maxForGroup = Math.max(0, MAX_MATCHES - (total.value - prevCount));
  const res = collectTurnDomRanges(group.id, group.turnIndex, rowEl, q, maxForGroup, prevCount === 0);

  if (res.ranges.length === 0) {
    groups.splice(groupIndex, 1);
    rebuildOffsets();
    if (total.value === 0) {
      current.value = 0;
      syncHighlights();
      updateRings();
    } else {
      current.value = direction >= 0
        ? Math.min(groupOffsets[groupIndex] ?? 0, total.value - 1)
        : ((groupOffsets[groupIndex] ?? total.value) - 1 + total.value) % total.value;
    }
    return null;
  }

  group.el = rowEl;
  group.ranges = res.ranges;
  group.source = 'dom';
  if (res.truncated) truncated.value = true;
  if (prevCount !== res.ranges.length) {
    group.count = res.ranges.length;
    rebuildOffsets();
  }
  const clampedLocal =
    direction < 0 && targetLocalIndex === prevCount - 1 && res.ranges.length > prevCount
      ? res.ranges.length - 1
      : Math.min(targetLocalIndex, res.ranges.length - 1);
  current.value = groupOffsets[groupIndex]! + clampedLocal;
  return group.ranges[clampedLocal]!;
}

// A folded message with the match in it unfolds first: it cancels `beforematch`. That changes the chat,
// so the match is looked up again once it has rendered, without a second unfold.
function unfoldsFirst(range: Range, token: number, direction: 1 | -1, unfolded: boolean): boolean {
  const unfolds = !unfolded && range.startContainer.parentElement?.dispatchEvent(new Event('beforematch', { bubbles: true, cancelable: true })) === false;
  if (unfolds) {
    void nextTick(() => {
      if (!disposed && token === navSeq) void revealMatch(direction, true);
    });
  }
  return unfolds;
}

async function revealMatch(direction: 1 | -1 = 1, unfolded = false): Promise<void> {
  const wasNavigating = navigatingTurn;
  const token = ++navSeq;
  cancelDeferredMountedRefresh();
  const loc = locateGlobal(current.value);
  if (loc === null) {
    navigatingTurn = false;
    if (wasNavigating) props.releaseTurn?.();
    syncHighlights();
    updateRings();
    return;
  }

  if (loc.group.ranges !== null) {
    const range = loc.group.ranges[loc.localIndex];
    if (isLiveRange(range)) {
      if (unfoldsFirst(range, token, direction, unfolded)) return;
      navigatingTurn = false;
      if (wasNavigating) props.releaseTurn?.();
      syncHighlights();
      props.reveal(range);
      updateRings();
      void nextTick(() => {
        if (!disposed && token === navSeq) updateRings();
      });
      return;
    }
  }

  if (loc.group.kind === 'turn') {
    const listEl = transcriptRoot()?.querySelector(':scope > .transcript-list') ?? null;
    const mountedEl = listEl ? mountedTurnRows(listEl).get(loc.group.id) ?? null : null;
    if (mountedEl !== null && mountedEl.isConnected) {
      navigatingTurn = false;
      if (wasNavigating) props.releaseTurn?.();
      const range = scanAndSelectMountedGroup(loc.groupIndex, loc.localIndex, mountedEl, activeQuery, direction);
      if (range !== null) {
        if (unfoldsFirst(range, token, direction, unfolded)) return;
        syncHighlights();
        props.reveal(range);
        updateRings();
        void nextTick(() => {
          if (!disposed && token === navSeq) updateRings();
        });
      } else if (total.value > 0) {
        void revealMatch(direction);
      }
      return;
    }
  }

  if (loc.group.kind !== 'turn' || !props.revealTurn) {
    navigatingTurn = false;
    if (wasNavigating) props.releaseTurn?.();
    syncHighlights();
    updateRings();
    return;
  }

  const targetTurnId = loc.group.id;
  const targetLocalIndex = loc.localIndex;
  const q = activeQuery;
  syncHighlights();
  updateRings();

  navigatingTurn = true;
  let rowEl: HTMLElement | null = null;
  try {
    rowEl = await props.revealTurn(targetTurnId);
  } catch {
    if (token === navSeq) props.releaseTurn?.();
    return;
  } finally {
    if (token === navSeq) navigatingTurn = false;
  }
  if (disposed || token !== navSeq || q !== activeQuery) return;
  if (!rowEl || !rowEl.isConnected) {
    props.releaseTurn?.();
    return;
  }

  const groupIndex = groups.findIndex((g) => g.kind === 'turn' && g.id === targetTurnId);
  if (groupIndex === -1) {
    props.releaseTurn?.();
    return;
  }

  const range = scanAndSelectMountedGroup(groupIndex, targetLocalIndex, rowEl, q, direction);
  if (range === null) {
    props.releaseTurn?.();
    if (total.value > 0) void revealMatch(direction);
    return;
  }

  // The turn stays held until the match is shown in the unfolded message.
  if (unfoldsFirst(range, token, direction, unfolded)) {
    navigatingTurn = true;
    return;
  }
  syncHighlights();
  props.reveal(range, { smooth: false });
  props.releaseTurn?.();
  updateRings();
  void nextTick(() => {
    if (!disposed && token === navSeq) updateRings();
  });
  if (typeof requestAnimationFrame === 'function') {
    deferredMountedRefreshFrame = requestAnimationFrame(() => {
      deferredMountedRefreshFrame = null;
      if (disposed || token !== navSeq || navigatingTurn || q !== activeQuery) return;
      refreshMountedTurnRanges();
      syncHighlights();
      updateRings();
    });
  }
}

function step(delta: number): void {
  if (total.value === 0) return;
  current.value = (current.value + delta + total.value) % total.value;
  void revealMatch(delta >= 0 ? 1 : -1);
}

function scheduleAutoRefresh(): void {
  if (disposed || query.value.trim() === '' || searchTimer !== null) return;
  if (!navigatingTurn && Date.now() - lastAutoRefreshAt >= STREAM_REFRESH_MAX_WAIT_MS) {
    lastAutoRefreshAt = Date.now();
    if (mutationTimer !== null) {
      clearTimeout(mutationTimer);
      mutationTimer = null;
    }
    runSearch(false);
    return;
  }
  if (mutationTimer !== null) clearTimeout(mutationTimer);
  mutationTimer = setTimeout(() => {
    mutationTimer = null;
    if (disposed || searchTimer !== null || query.value.trim() === '') return;
    if (navigatingTurn) {
      scheduleAutoRefresh();
      return;
    }
    lastAutoRefreshAt = Date.now();
    runSearch(false);
  }, MUTATION_DEBOUNCE_MS);
}

function scheduleImmediateRefresh(): void {
  if (disposed || query.value.trim() === '' || searchTimer !== null) return;
  if (mutationTimer !== null) {
    clearTimeout(mutationTimer);
    mutationTimer = null;
  }
  if (immediateRefreshFrame !== null) return;
  const run = (): void => {
    immediateRefreshFrame = null;
    if (disposed || searchTimer !== null || query.value.trim() === '') return;
    if (navigatingTurn) {
      scheduleAutoRefresh();
      return;
    }
    lastAutoRefreshAt = Date.now();
    runSearch(false);
  };
  if (typeof requestAnimationFrame === 'function') {
    immediateRefreshFrame = requestAnimationFrame(run);
  } else {
    run();
  }
}

watch(
  () => props.sessionId,
  () => {
    domCountCache.clear();
    unresolvedDomZeroTurns.clear();
    cancelPendingNavigation(true);
    cancelImmediateRefresh();
    cancelVirtualMountRefresh();
    if (mutationTimer !== null) {
      clearTimeout(mutationTimer);
      mutationTimer = null;
    }
    if (scrollRingTimer !== null) {
      clearTimeout(scrollRingTimer);
      scrollRingTimer = null;
    }
    lastAutoRefreshAt = Date.now();
    groups = [];
    groupOffsets = [];
    total.value = 0;
    truncated.value = false;
    current.value = 0;
    clearSearchHighlights();
    ringRects.value = [];
    if (query.value.trim() !== '' && searchTimer === null) {
      void nextTick(() => {
        if (!disposed && searchTimer === null && query.value.trim() !== '') runSearch(false);
      });
    }
  },
);

watch(
  () => props.turns,
  () => {
    scheduleAutoRefresh();
  },
  { flush: 'post' },
);

function onInputKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Enter') return;
  if (isImeKeyEvent(event)) return;
  event.preventDefault();
  if (searchTimer !== null) {
    runSearch(event.shiftKey ? 'backward' : 'first');
    return;
  }
  step(event.shiftKey ? -1 : 1);
}

function onContainerKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return;
  if (isImeKeyEvent(event)) return;
  event.preventDefault();
  event.stopPropagation();
  emit('close');
}

function focusInput(): void {
  const el = inputRef.value;
  if (!el) return;
  el.focus();
  el.select();
}
defineExpose({ focusInput });

onMounted(() => {
  void nextTick(() => inputRef.value?.focus());
  if (props.pane && typeof MutationObserver === 'function') {
    observer = new MutationObserver((mutations) => {
      if (query.value.trim() === '') return;
      if (mutations.every((m) => isIgnorableMutation(m, props.pane))) {
        if (mutations.some(hasAddedVirtualizedRow)) {
          scheduleMountedRangeRefresh();
        }
        return;
      }
      if (mutations.some(isEnhancementReadyMutation) || hasDisconnectedActiveRange()) {
        scheduleImmediateRefresh();
        return;
      }
      scheduleAutoRefresh();
    });
    observer.observe(props.pane, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: [
        'inert',
        'open',
        'style',
        'class',
        'data-markstream-host-hidden',
        'data-markstream-enhancement-state',
      ],
    });
  }
  props.pane?.addEventListener('scroll', onPaneScroll, { passive: true });
  const layoutTargets = [props.pane, props.pane?.querySelector('.content-wrap') ?? null];
  if (typeof ResizeObserver === 'function') {
    paneResizeObserver = new ResizeObserver(() => refreshMountedHighlightsAndRings());
    for (const target of layoutTargets) {
      if (target) paneResizeObserver.observe(target);
    }
  }
});

onUnmounted(() => {
  disposed = true;
  cancelPendingNavigation(true);
  cancelImmediateRefresh();
  cancelVirtualMountRefresh();
  if (searchTimer !== null) clearTimeout(searchTimer);
  if (mutationTimer !== null) clearTimeout(mutationTimer);
  if (scrollRingTimer !== null) clearTimeout(scrollRingTimer);
  observer?.disconnect();
  observer = null;
  paneResizeObserver?.disconnect();
  paneResizeObserver = null;
  props.pane?.removeEventListener('scroll', onPaneScroll);
  clearSearchHighlights();
});
</script>

<template>
  <div class="tsearch" :class="{ mobile }" role="search" @keydown="onContainerKeydown">
    <div class="tsearch-main">
      <Icon class="tsearch-icon" name="search" size="sm" aria-hidden="true" />
      <input
        ref="inputRef"
        v-model="query"
        type="text"
        class="tsearch-input"
        :placeholder="t('conversation.search.placeholder')"
        autocapitalize="off"
        autocomplete="off"
        spellcheck="false"
        @input="onQueryInput"
        @keydown="onInputKeydown"
      />
      <span v-if="searching" class="tsearch-spin">
        <Spinner size="sm" :label="t('conversation.search.searching')" />
      </span>
      <span class="tsearch-sep" aria-hidden="true" />
      <IconButton class="tsearch-close" size="sm" :label="t('conversation.search.close')" :tooltip="t('conversation.search.close')" @click="emit('close')">
        <Icon name="close" />
      </IconButton>
    </div>
    <div class="tsearch-foot-wrap" :class="{ open: footerVisible }" :inert="!footerVisible">
      <div class="tsearch-foot">
        <IconButton
          size="sm"
          :label="t('conversation.search.previous')"
          :tooltip="t('conversation.search.previous')"
          :disabled="total === 0"
          @click="step(-1)"
        >
          <Icon name="arrow-up" />
        </IconButton>
        <IconButton
          size="sm"
          :label="t('conversation.search.next')"
          :tooltip="t('conversation.search.next')"
          :disabled="total === 0"
          @click="step(1)"
        >
          <Icon name="arrow-down" />
        </IconButton>
        <span class="tsearch-count" role="status">{{ countLabel }}</span>
      </div>
    </div>

    <Teleport v-if="pane" :to="pane">
      <div class="tsearch-rings" aria-hidden="true">
        <div v-for="(rect, i) in ringRects" :key="i" class="tsearch-ring" :style="rect" />
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.tsearch {
  position: absolute;
  top: calc(var(--panel-head-h, 48px) + var(--space-3));
  right: var(--space-3);
  z-index: var(--z-sticky);
  width: min(var(--p-findbar-w), calc(100% - var(--space-3) * 2));
  background: var(--color-surface-raised);
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-2xl);
  box-shadow: var(--shadow-menu);
  animation: kimi-card-in var(--duration-slow) var(--ease-out) backwards;
}
.tsearch.mobile {
  top: var(--space-3);
}
.tsearch::after {
  content: '';
  position: absolute;
  inset: 0;
  border: inherit;
  border-color: var(--color-composer-focus-line);
  border-radius: var(--radius-2xl);
  opacity: 0;
  pointer-events: none;
  transition: opacity var(--duration-slow) var(--ease-in-out);
}
.tsearch:focus-within::after {
  opacity: 1;
}

.tsearch-main {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-1) var(--space-2);
  min-height: calc(var(--space-8) + 2 * var(--space-1));
}
.tsearch-icon {
  flex: none;
  margin-left: var(--space-1);
  color: var(--color-text-muted);
}
.tsearch-input {
  flex: 1;
  min-width: 0;
  height: var(--space-8);
  padding: 0;
  border: none;
  background: transparent;
  font-family: var(--font-ui);
  font-size: var(--text-base);
  color: var(--color-text);
}
.tsearch-input:focus-visible {
  outline: none;
}
.tsearch-input::placeholder {
  color: var(--color-text-muted);
}
.tsearch-spin {
  display: inline-flex;
  flex: none;
}
.tsearch-sep {
  flex: none;
  width: var(--p-hairline);
  height: var(--space-4);
  background: var(--color-line);
}
.tsearch .tsearch-close {
  border-radius: var(--radius-full);
}

.tsearch-foot-wrap {
  display: grid;
  grid-template-rows: 0fr;
  transition: grid-template-rows var(--duration-slow) var(--ease-out);
}
.tsearch-foot-wrap.open {
  grid-template-rows: 1fr;
}
.tsearch-foot {
  overflow: hidden;
  min-height: 0;
  display: flex;
  align-items: center;
  gap: var(--space-1);
  padding: 0 var(--space-2);
}
.tsearch-foot-wrap.open .tsearch-foot {
  padding: var(--space-1) var(--space-2);
  border-top: var(--p-hairline) solid var(--color-line);
}
.tsearch-count {
  margin-left: auto;
  padding-right: var(--space-1);
  font-size: var(--text-sm);
  color: var(--color-text-muted);
  white-space: nowrap;
  user-select: none;
}

.tsearch-rings {
  position: absolute;
  inset: 0;
  pointer-events: none;
}
.tsearch-ring {
  position: absolute;
  box-sizing: content-box;
  border: var(--p-findring-w) solid var(--color-warning);
  margin: calc(-1 * var(--p-findring-w));
  border-radius: var(--radius-xs);
  pointer-events: none;
}
</style>
