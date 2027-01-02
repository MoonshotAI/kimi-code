<script setup lang="ts">
import { computed, h, inject, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch, type FunctionalComponent } from 'vue';
import { useI18n } from 'vue-i18n';
import type { DiffViewLine } from '../../core/client/types';
import { isEditableTarget } from '../../core/lib';
import { buildLineSegments, type DiffTextSegment } from './diffSegments';
import {
  buildSplitRows,
  buildUnifiedRows,
  computeLineWordMarks,
  forEachUnifiedChangePair,
  type ChangeHunk,
  type DiffCell,
  type DiffLayout,
  type DiffTextRange,
  type SplitDiffRow,
  type UnifiedDiffRow,
} from './diffModel';
import type { HighlightToken } from '../lib/shikiHighlighter';
import {
  addPinnedSelectionRows,
  buildFullWindow,
  buildVirtualWindow,
  measureFontMetrics,
  syncBaseRowHeight,
  useFontScale,
  useSelectionPinning,
  type VirtualWindowResult,
} from '../lib/virtualWindow';
import type { DiffSide, DiffTokensLookup } from './useDiffHighlighter';
import ChangesCommentBox from './ChangesCommentBox.vue';
import { CommentSessionKey } from './commentSession';
import { lineKey, pickKey, rangeLabel, targetOf, type CommentPick, type DiffCommentTarget } from './commentRange';
import { prefersReducedMotion, useSlide } from './changesMotion';
import {
  appendDiffRowTexts,
  CHANGES_DEFAULT_ROW_HEIGHT,
  diffRowCodeSelector,
  extractMountedRowSelections,
  type CardViewportSlice,
} from './changesViewport';

const props = withDefaults(
  defineProps<{
    hunk: ChangeHunk;
    fileName: string;
    layout: DiffLayout;
    wrap: boolean;
    wordHighlight: boolean;
    hideWhitespace: boolean;
    tokensFor: DiffTokensLookup;
    lineDigits?: number;
    commentTarget?: DiffCommentTarget | null;
    commentPick?: CommentPick | null;
    commentDraft?: string;
    viewportSlice?: CardViewportSlice | null;
    pinnedPickKey?: string | null;
  }>(),
  {
    lineDigits: 3,
    commentTarget: null,
    commentPick: null,
    commentDraft: '',
    viewportSlice: undefined,
    pinnedPickKey: null,
  },
);

const emit = defineEmits<{
  startComment: [target: DiffCommentTarget];
  updateCommentDraft: [value: string];
  submitComment: [];
  cancelComment: [];
  heightChange: [height: number];
}>();

const { t } = useI18n();

const colorStyleCache = new Map<string, Readonly<{ color: string }>>();
const markStyleCache = new Map<string, Readonly<{ '--cdl-token': string }>>();

function colorStyleOf(color: string): Readonly<{ color: string }> {
  let cached = colorStyleCache.get(color);
  if (cached === undefined) {
    cached = Object.freeze({ color });
    colorStyleCache.set(color, cached);
  }
  return cached;
}

function markStyleOf(color: string): Readonly<{ '--cdl-token': string }> {
  let cached = markStyleCache.get(color);
  if (cached === undefined) {
    cached = Object.freeze({ '--cdl-token': color });
    markStyleCache.set(color, cached);
  }
  return cached;
}

const DiffCodeSegments: FunctionalComponent<{ segments: readonly DiffTextSegment[] }> = (segProps) =>
  segProps.segments.map((seg, i) => {
    if (seg.marked) return h('mark', { key: i, style: seg.color ? markStyleOf(seg.color) : undefined }, seg.text);
    if (seg.color) return h('span', { key: i, style: colorStyleOf(seg.color) }, seg.text);
    return seg.text;
  });
DiffCodeSegments.props = ['segments'];

function targetKey(target: DiffCommentTarget | null | undefined): string | null {
  return target ? `${target.side}:${target.line}` : null;
}

function hunkContainsTarget(target: DiffCommentTarget | null | undefined): boolean {
  if (!target) return false;
  const matches = (line: DiffViewLine): boolean => (target.side === 'old' ? line.oldNo : line.newNo) === target.line;
  return Boolean(props.hunk.lead?.some(matches) || props.hunk.lines.some(matches));
}

const leavingCommentKey = shallowRef<string | null>(null);
watch(
  () => props.commentTarget,
  (next, prev) => {
    const prevKey = targetKey(prev);
    if (prevKey !== null && prevKey !== targetKey(next) && hunkContainsTarget(prev)) {
      leavingCommentKey.value = prevKey;
    }
  },
  { flush: 'sync' },
);

function hasCommentTransition(oldNo: number | undefined, newNo: number | undefined): boolean {
  if (isCommentTarget(oldNo, newNo)) return true;
  const leaving = leavingCommentKey.value;
  if (leaving === null) return false;
  const colon = leaving.indexOf(':');
  const side = leaving.slice(0, colon);
  const line = Number(leaving.slice(colon + 1));
  return line === (side === 'old' ? oldNo : newNo);
}

const session = inject(CommentSessionKey, null);
const slide = useSlide({
  kind: 'height',
  fade: true,
  enter: '--duration-slow',
  skip: (_el, phase) => phase === 'enter' && session !== null && session.shownId === session.id,
});
const boxSlide = {
  ...slide,
  onEnter(el: Element, done: () => void): void {
    const fresh = session?.shownId !== session?.id;
    slide.onEnter(el, () => {
      done();
      if (fresh) el.scrollIntoView?.({ block: 'nearest', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    });
    if (session) session.shownId = session.id;
  },
  onLeave(el: Element, done: () => void): void {
    if (session && Number((el as HTMLElement).dataset.session) === session.id) done();
    else slide.onLeave(el, done);
  },
  onAfterLeave(el: Element): void {
    slide.onAfterLeave(el);
    leavingCommentKey.value = null;
    measureCommentBoxHeight();
  },
};

const isVirtualized = computed(() => props.viewportSlice !== undefined);

const unifiedData = computed<{ rows: UnifiedDiffRow[]; partners: WeakMap<DiffCell, string> }>(() => {
  if (props.layout !== 'unified') return { rows: [], partners: new WeakMap() };
  const eagerMarks = props.wordHighlight && !isVirtualized.value;
  const rows = buildUnifiedRows(props.hunk, { wordHighlight: eagerMarks, hideWhitespace: props.hideWhitespace });
  const partners = new WeakMap<DiffCell, string>();
  if (props.wordHighlight && !eagerMarks) {
    forEachUnifiedChangePair(rows, (del, add) => {
      partners.set(del, add.text);
      partners.set(add, del.text);
    });
  }
  return { rows, partners };
});

const splitData = computed<{ rows: SplitDiffRow[]; partners: WeakMap<DiffCell, string> }>(() => {
  if (props.layout !== 'split') return { rows: [], partners: new WeakMap() };
  const eagerMarks = props.wordHighlight && !isVirtualized.value;
  const rows = buildSplitRows(props.hunk, { wordHighlight: eagerMarks, hideWhitespace: props.hideWhitespace });
  const partners = new WeakMap<DiffCell, string>();
  if (props.wordHighlight && !eagerMarks) {
    for (const row of rows) {
      if (row.left && row.right && row.left.kind === 'del' && row.right.kind === 'add') {
        partners.set(row.left, row.right.text);
        partners.set(row.right, row.left.text);
      }
    }
  }
  return { rows, partners };
});

const unifiedRows = computed(() => unifiedData.value.rows);
const splitRows = computed(() => splitData.value.rows);

const lazyMarksCache = new WeakMap<DiffCell, readonly DiffTextRange[] | null>();
function marksOf(cell: DiffCell): readonly DiffTextRange[] | undefined {
  if (!props.wordHighlight) return undefined;
  if (cell.marks !== undefined) return cell.marks;
  const cached = lazyMarksCache.get(cell);
  if (cached !== undefined) return cached ?? undefined;
  const partners = props.layout === 'unified' ? unifiedData.value.partners : splitData.value.partners;
  const partnerText = partners.get(cell);
  if (partnerText === undefined) {
    lazyMarksCache.set(cell, null);
    return undefined;
  }
  const marks = cell.kind === 'del'
    ? computeLineWordMarks(cell.text, partnerText)?.oldMarks
    : computeLineWordMarks(partnerText, cell.text)?.newMarks;
  lazyMarksCache.set(cell, marks ?? null);
  return marks;
}

interface SegmentCacheEntry {
  oldTokens?: readonly HighlightToken[] | null;
  oldMarks?: readonly DiffTextRange[];
  oldSegs?: readonly DiffTextSegment[];
  newTokens?: readonly HighlightToken[] | null;
  newMarks?: readonly DiffTextRange[];
  newSegs?: readonly DiffTextSegment[];
}

const segmentCache = new WeakMap<DiffCell, SegmentCacheEntry>();
function segmentsOf(cell: DiffCell, side: DiffSide): readonly DiffTextSegment[] {
  const tokens = props.tokensFor(side, side === 'old' ? cell.oldNo : cell.newNo);
  const marks = marksOf(cell);
  let entry = segmentCache.get(cell);
  if (side === 'old') {
    if (entry && entry.oldSegs !== undefined && entry.oldTokens === tokens && entry.oldMarks === marks) {
      return entry.oldSegs;
    }
    const built = buildLineSegments(cell.text, tokens, marks);
    if (!entry) {
      entry = {};
      segmentCache.set(cell, entry);
    }
    entry.oldTokens = tokens;
    entry.oldMarks = marks;
    entry.oldSegs = built;
    return built;
  }
  if (entry && entry.newSegs !== undefined && entry.newTokens === tokens && entry.newMarks === marks) {
    return entry.newSegs;
  }
  const built = buildLineSegments(cell.text, tokens, marks);
  if (!entry) {
    entry = {};
    segmentCache.set(cell, entry);
  }
  entry.newTokens = tokens;
  entry.newMarks = marks;
  entry.newSegs = built;
  return built;
}

function cellNo(cell: DiffCell | null, side: DiffSide): number | undefined {
  if (!cell) return undefined;
  return side === 'old' ? cell.oldNo : cell.newNo;
}

function commentOn(cell: DiffCell, side: DiffSide): void {
  if (cellNo(cell, side) !== undefined) emit('startComment', targetOf(cell, 'new'));
}

const markedKeys = computed(() => new Set(props.commentPick?.covered.map(lineKey)));

function isMarked(cell: DiffCell | null, side?: DiffSide): boolean {
  if (!cell || (side !== undefined && props.commentPick?.side !== 'both' && props.commentPick?.side !== side)) return false;
  return markedKeys.value.has(lineKey(cell));
}

const commentRangeLabel = computed(() =>
  props.commentPick && props.commentPick.covered.length > 1 ? rangeLabel(props.commentPick, t) : undefined,
);

function isCommentTarget(oldNo: number | undefined, newNo: number | undefined): boolean {
  const target = props.commentTarget;
  return !!target && target.line === (target.side === 'old' ? oldNo : newNo);
}

const SPLIT_SIDES = ['old', 'new'] as const;

function splitCellOf(row: SplitDiffRow, side: DiffSide): DiffCell | null {
  return side === 'old' ? row.left : row.right;
}

function rowKeyAt(index: number): string {
  return props.layout === 'unified' ? unifiedRows.value[index]!.key : splitRows.value[index]!.key;
}

function rowHasCommentTransition(index: number): boolean {
  if (props.layout === 'unified') {
    const row = unifiedRows.value[index]!;
    return hasCommentTransition(row.oldNo, row.newNo);
  }
  const row = splitRows.value[index]!;
  return hasCommentTransition(row.left?.oldNo, row.right?.newNo);
}

function rowIsCommentTarget(index: number): boolean {
  if (props.layout === 'unified') {
    const row = unifiedRows.value[index]!;
    return isCommentTarget(row.oldNo, row.newNo);
  }
  const row = splitRows.value[index]!;
  return isCommentTarget(row.left?.oldNo, row.right?.newNo);
}

const commentBoxProps = computed(() => ({
  fileName: props.fileName,
  line: props.commentTarget?.line ?? 0,
  deleted: props.commentTarget?.side === 'old',
  range: commentRangeLabel.value,
  draft: props.commentDraft,
}));

function commentLabel(cell: DiffCell): string {
  return cell.kind === 'del' ? t('diff.commentOnDeletedLine', { line: cell.oldNo }) : t('diff.commentOnLine', { line: cell.newNo });
}

// Virtualization state
const rowsEl = ref<HTMLElement>();
const oldBarEl = ref<HTMLElement>();
const newBarEl = ref<HTMLElement>();
const rowHeight = shallowRef(CHANGES_DEFAULT_ROW_HEIGHT);
const commentBoxHeight = shallowRef(0);
const charsPerLine = shallowRef(60);
const measuredWrapHeights = new Map<string, number>();
const wrapHeightVersion = shallowRef(0);
const fontScale = useFontScale();
const selectionSpan = useSelectionPinning(rowsEl, isVirtualized);
let lastWrapWidth = 0;
let fixedRowHeightMeasured = false;
let emittedCustomHeight = false;

function estimateWrappedHeight(index: number): number {
  const base = rowHeight.value;
  if (!props.wrap) return base;
  const cpl = Math.max(16, charsPerLine.value);
  if (props.layout === 'unified') {
    const row = unifiedRows.value[index];
    if (!row) return base;
    const known = measuredWrapHeights.get(row.key);
    if (known !== undefined) return known;
    return Math.max(1, Math.ceil(row.text.length / cpl)) * base;
  }
  const row = splitRows.value[index];
  if (!row) return base;
  const known = measuredWrapHeights.get(row.key);
  if (known !== undefined) return known;
  const longest = Math.max(row.left?.text.length ?? 0, row.right?.text.length ?? 0);
  return Math.max(1, Math.ceil(longest / cpl)) * base;
}

const wrapOffsets = computed<number[] | null>(() => {
  if (!isVirtualized.value || !props.wrap) return null;
  void wrapHeightVersion.value;
  const count = props.layout === 'unified' ? unifiedRows.value.length : splitRows.value.length;
  const offsets: number[] = [0];
  for (let i = 0; i < count; i++) {
    offsets.push(offsets[i]! + estimateWrappedHeight(i));
  }
  return offsets;
});

function collectPinnedIndices(count: number): Set<number> {
  const pinned = new Set<number>();
  if (count === 0) return pinned;
  addPinnedSelectionRows(pinned, selectionSpan.value, count);
  const hasComment = props.commentTarget !== null || leavingCommentKey.value !== null;
  const pick = props.pinnedPickKey;
  if (!hasComment && pick === null) return pinned;
  if (props.layout === 'unified') {
    const rows = unifiedRows.value;
    for (let i = 0; i < count; i++) {
      const row = rows[i]!;
      if (hasComment && hasCommentTransition(row.oldNo, row.newNo)) pinned.add(i);
      if (pick !== null && pickKey(row, 'unified') === pick) pinned.add(i);
    }
  } else {
    const rows = splitRows.value;
    for (let i = 0; i < count; i++) {
      const row = rows[i]!;
      if (hasComment && hasCommentTransition(row.left?.oldNo, row.right?.newNo)) pinned.add(i);
      if (pick !== null && ((row.left && pickKey(row.left, 'old') === pick) || (row.right && pickKey(row.right, 'new') === pick))) {
        pinned.add(i);
      }
    }
  }
  return pinned;
}

const activeWindow = computed<VirtualWindowResult>(() => {
  const count = props.layout === 'unified' ? unifiedRows.value.length : splitRows.value.length;
  if (!isVirtualized.value) return buildFullWindow(count, rowHeight.value);
  return buildVirtualWindow(count, rowHeight.value, wrapOffsets.value, props.viewportSlice, collectPinnedIndices(count));
});

const rootStyle = computed<Readonly<Record<string, string>>>(() => ({ '--cdl-digits': String(props.lineDigits) }));

const maxUnifiedChars = computed(() => {
  if (!isVirtualized.value || props.layout !== 'unified' || props.wrap) return 0;
  let max = 0;
  for (const row of unifiedRows.value) {
    if (row.text.length > max) max = row.text.length;
  }
  return max;
});

const hwidthStyle = computed(() =>
  maxUnifiedChars.value > 0
    ? { width: `calc(${maxUnifiedChars.value}ch + var(--cdl-number) * 2 + 64px)` }
    : undefined,
);

const sideScroll = ref({ oldWidth: 0, newWidth: 0, oldScrollable: false, newScrollable: false });
const savedScrollLeft = { old: 0, new: 0 };
const lastSideClientWidth = { old: 0, new: 0 };

function sideCells(side: DiffSide): HTMLElement[] {
  const root = rowsEl.value;
  if (!root) return [];
  return Array.from(root.querySelectorAll<HTMLElement>(side === 'old' ? '.cdl-code.cdl-left' : '.cdl-code:not(.cdl-left)'));
}

function measureSideScroll(): void {
  if (props.layout !== 'split' || props.wrap) return;
  const measure = (side: DiffSide, prevWidth: number): { width: number; scrollable: boolean } => {
    const cells = sideCells(side);
    let client = 0;
    for (const el of cells) {
      if (el.clientWidth > client) client = el.clientWidth;
    }
    const clientChanged =
      client > 0 && lastSideClientWidth[side] > 0 && Math.abs(client - lastSideClientWidth[side]) > 1;
    if (client > 0) lastSideClientWidth[side] = client;
    let width = isVirtualized.value && !clientChanged ? prevWidth : 0;
    for (const el of cells) {
      if (el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1 && el.scrollWidth > width) {
        width = el.scrollWidth;
      }
    }
    const scrollable = client > 0 && width > client + 1;
    return { width: scrollable ? width : 0, scrollable };
  };
  const oldM = measure('old', sideScroll.value.oldWidth);
  const newM = measure('new', sideScroll.value.newWidth);
  if (
    oldM.width !== sideScroll.value.oldWidth ||
    newM.width !== sideScroll.value.newWidth ||
    oldM.scrollable !== sideScroll.value.oldScrollable ||
    newM.scrollable !== sideScroll.value.newScrollable
  ) {
    sideScroll.value = {
      oldWidth: oldM.width,
      newWidth: newM.width,
      oldScrollable: oldM.scrollable,
      newScrollable: newM.scrollable,
    };
  }
}

function syncSideScroll(side: DiffSide, left: number, source: HTMLElement): void {
  savedScrollLeft[side] = left;
  const bar = side === 'old' ? oldBarEl.value : newBarEl.value;
  if (bar && bar !== source && Math.abs(bar.scrollLeft - left) > 0.5) bar.scrollLeft = left;
  for (const el of sideCells(side)) {
    if (el !== source && Math.abs(el.scrollLeft - left) > 0.5) el.scrollLeft = left;
  }
}

function restoreSplitScrollLeft(): void {
  if (props.layout !== 'split' || props.wrap) return;
  for (const side of ['old', 'new'] as const) {
    const left = savedScrollLeft[side];
    if (left <= 0) continue;
    for (const el of sideCells(side)) {
      if (Math.abs(el.scrollLeft - left) > 0.5) el.scrollLeft = left;
    }
  }
}

function onRowsScrollCapture(event: Event): void {
  const target = event.target;
  if (!(target instanceof HTMLElement) || !target.classList.contains('cdl-code')) return;
  syncSideScroll(target.classList.contains('cdl-left') ? 'old' : 'new', target.scrollLeft, target);
}

function onBarScroll(side: DiffSide, event: Event): void {
  const target = event.target;
  if (target instanceof HTMLElement) syncSideScroll(side, target.scrollLeft, target);
}

function onRowsCopy(event: ClipboardEvent): void {
  if (event.defaultPrevented || isEditableTarget(event.target)) return;
  const root = rowsEl.value;
  const clip = event.clipboardData;
  if (!root || !clip || !isVirtualized.value) return;
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
  const range = sel.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return;

  const selectSide = root.closest<HTMLElement>('.cp-list')?.dataset.selectSide;
  const codeSelector = diffRowCodeSelector(props.layout, selectSide);
  const { matched, mountedIndices, firstRowIdx, lastRowIdx, mountedRowCount } = extractMountedRowSelections(root, range, codeSelector);
  if (mountedRowCount === 0 || lastRowIdx < firstRowIdx || lastRowIdx - firstRowIdx + 1 <= mountedRowCount) return;

  const parts: string[] = [];
  appendDiffRowTexts(parts, matched, firstRowIdx, lastRowIdx, props.layout, selectSide, unifiedRows.value, splitRows.value, mountedIndices);
  if (parts.length === 0) return;
  clip.setData('text/plain', parts.join('\n'));
  event.preventDefault();
  event.stopPropagation();
}

function measureCommentBoxHeight(): void {
  const box = rowsEl.value?.querySelector<HTMLElement>('.ccb');
  const next = box ? box.offsetHeight : 0;
  if (Math.abs(next - commentBoxHeight.value) > 0.5) {
    commentBoxHeight.value = next;
  }
}

function measureMountedRows(): void {
  const root = rowsEl.value;
  if (!root || !isVirtualized.value) return;
  measureCommentBoxHeight();
  if (!props.wrap) {
    if (fixedRowHeightMeasured) return;
    const first = root.querySelector<HTMLElement>('.cdl-row, .cdl-srow');
    if (first && first.offsetHeight > 0) {
      fixedRowHeightMeasured = true;
      if (Math.abs(first.offsetHeight - rowHeight.value) > 0.5) {
        rowHeight.value = first.offsetHeight;
      }
    }
    return;
  }
  const { lineHeight, charWidth } = measureFontMetrics(root);
  const width = root.clientWidth;
  if (width > 0) {
    const codeWidth = props.layout === 'split' ? Math.max(80, width / 2 - 80) : Math.max(120, width - 110);
    const nextCpl = Math.max(16, Math.floor(codeWidth / charWidth));
    if (Math.abs(width - lastWrapWidth) > 4) {
      lastWrapWidth = width;
      measuredWrapHeights.clear();
      charsPerLine.value = nextCpl;
      wrapHeightVersion.value++;
    }
  }
  let changed = false;
  let minRowHeight = Number.POSITIVE_INFINITY;
  for (const el of root.querySelectorAll<HTMLElement>('[data-vkey]')) {
    const key = el.dataset.vkey;
    const h = el.offsetHeight;
    if (key === undefined || h <= 0) continue;
    if (h < minRowHeight) minRowHeight = h;
    const prev = measuredWrapHeights.get(key);
    if (prev === undefined || Math.abs(prev - h) > 0.5) {
      measuredWrapHeights.set(key, h);
      changed = true;
    }
  }
  if (!fixedRowHeightMeasured) {
    fixedRowHeightMeasured = syncBaseRowHeight(rowHeight, lineHeight, minRowHeight);
  }
  if (changed) wrapHeightVersion.value++;
}

watch(
  () => (isVirtualized.value ? activeWindow.value.totalHeight + commentBoxHeight.value : -1),
  (height) => {
    if (height < 0) return;
    const needsCustom =
      props.wrap ||
      commentBoxHeight.value > 0 ||
      Math.abs(rowHeight.value - CHANGES_DEFAULT_ROW_HEIGHT) > 0.5;
    if (needsCustom || emittedCustomHeight) {
      emittedCustomHeight = needsCustom;
      emit('heightChange', height);
    }
  },
  { immediate: true },
);

watch(
  () => [props.commentTarget, props.commentDraft, leavingCommentKey.value] as const,
  () => void nextTick(measureCommentBoxHeight),
);

watch(fontScale, () => {
  fixedRowHeightMeasured = false;
  lastWrapWidth = 0;
  lastSideClientWidth.old = 0;
  lastSideClientWidth.new = 0;
  sideScroll.value = { oldWidth: 0, newWidth: 0, oldScrollable: false, newScrollable: false };
  measuredWrapHeights.clear();
  wrapHeightVersion.value++;
  void nextTick(() => {
    measureSideScroll();
    measureMountedRows();
  });
});

let rowsObserver: ResizeObserver | undefined;
onMounted(() => {
  if (typeof ResizeObserver !== 'undefined') {
    rowsObserver = new ResizeObserver(() => {
      if (props.layout === 'split' && !props.wrap) measureSideScroll();
      if (props.wrap || !fixedRowHeightMeasured) measureMountedRows();
      if (props.commentTarget !== null) measureCommentBoxHeight();
    });
    if (rowsEl.value) rowsObserver.observe(rowsEl.value);
  }
  void document.fonts?.ready.then(() => {
    fixedRowHeightMeasured = false;
    lastWrapWidth = 0;
    lastSideClientWidth.old = 0;
    lastSideClientWidth.new = 0;
    measuredWrapHeights.clear();
    wrapHeightVersion.value++;
    measureSideScroll();
    measureMountedRows();
  });
  void nextTick(() => {
    measureSideScroll();
    measureMountedRows();
  });
});

watch(
  () => [props.layout, props.wrap, props.hunk, props.wordHighlight, props.hideWhitespace] as const,
  () => {
    fixedRowHeightMeasured = false;
    lastWrapWidth = 0;
    emittedCustomHeight = false;
    leavingCommentKey.value = null;
    commentBoxHeight.value = 0;
    measuredWrapHeights.clear();
    savedScrollLeft.old = 0;
    savedScrollLeft.new = 0;
    lastSideClientWidth.old = 0;
    lastSideClientWidth.new = 0;
    sideScroll.value = { oldWidth: 0, newWidth: 0, oldScrollable: false, newScrollable: false };
    if (rowsEl.value) {
      rowsObserver?.unobserve(rowsEl.value);
      rowsObserver?.observe(rowsEl.value);
    }
    void nextTick(() => {
      measureSideScroll();
      measureMountedRows();
    });
  },
);

watch(
  () => [activeWindow.value.entries.length, activeWindow.value.entries[0]?.index ?? -1] as const,
  () => {
    if (props.layout === 'split' && !props.wrap) {
      measureSideScroll();
      restoreSplitScrollLeft();
    }
    if (isVirtualized.value && (props.wrap || !fixedRowHeightMeasured)) {
      measureMountedRows();
    }
  },
  { flush: 'post' },
);

onBeforeUnmount(() => rowsObserver?.disconnect());
</script>

<template>
  <div class="cdl" :class="{ 'cdl-wrap': wrap, 'cdl-split': layout === 'split' }" :style="rootStyle">
    <div ref="rowsEl" class="cdl-rows" @scroll.capture.passive="onRowsScrollCapture" @copy="onRowsCopy">
      <div
        v-if="hwidthStyle"
        class="cdl-hwidth"
        aria-hidden="true"
        :style="hwidthStyle"
      />
      <div v-if="activeWindow.spaceBefore > 0" class="cdl-vspace" aria-hidden="true" :style="activeWindow.spaceBeforeStyle" />
      <template v-for="entry in activeWindow.entries" :key="rowKeyAt(entry.index)">
        <div v-if="entry.gapBefore > 0" class="cdl-vspace" aria-hidden="true" :style="{ height: `${entry.gapBefore}px` }" />
        <div
          v-if="layout === 'unified'"
          class="cdl-row"
          :class="[`is-${unifiedRows[entry.index]!.kind}`, { 'is-marked': isMarked(unifiedRows[entry.index]!) }]"
          :data-line="unifiedRows[entry.index]!.newNo ?? unifiedRows[entry.index]!.oldNo"
          :data-row-index="entry.index"
          :data-vkey="wrap && isVirtualized ? unifiedRows[entry.index]!.key : undefined"
        >
          <span class="cdl-gut cdl-old">{{ unifiedRows[entry.index]!.oldNo ?? '' }}</span>
          <span class="cdl-gut cdl-new">
            {{ unifiedRows[entry.index]!.newNo ?? '' }}
            <button v-if="(unifiedRows[entry.index]!.newNo ?? unifiedRows[entry.index]!.oldNo) !== undefined" type="button" class="cdl-plus" :data-pick="pickKey(unifiedRows[entry.index]!, 'unified')" aria-keyshortcuts="Shift+ArrowUp Shift+ArrowDown" :aria-label="commentLabel(unifiedRows[entry.index]!)" @click.stop="commentOn(unifiedRows[entry.index]!, unifiedRows[entry.index]!.kind === 'del' ? 'old' : 'new')" />
          </span>
          <span class="cdl-marker" aria-hidden="true">{{ unifiedRows[entry.index]!.kind === 'add' ? '+' : unifiedRows[entry.index]!.kind === 'del' ? '−' : '' }}</span>
          <span class="cdl-code"><DiffCodeSegments :segments="segmentsOf(unifiedRows[entry.index]!, unifiedRows[entry.index]!.kind === 'del' ? 'old' : 'new')" /></span>
        </div>
        <div
          v-else
          class="cdl-srow"
          :data-row-index="entry.index"
          :data-vkey="wrap && isVirtualized ? splitRows[entry.index]!.key : undefined"
        >
          <template v-for="side in SPLIT_SIDES" :key="side">
            <span class="cdl-gut" :class="[side === 'new' ? 'cdl-right-gut' : undefined, splitCellOf(splitRows[entry.index]!, side) ? `is-${splitCellOf(splitRows[entry.index]!, side)!.kind}` : 'is-empty', { 'is-marked': isMarked(splitCellOf(splitRows[entry.index]!, side), side) }]">
              {{ cellNo(splitCellOf(splitRows[entry.index]!, side), side) ?? '' }}
              <button v-if="cellNo(splitCellOf(splitRows[entry.index]!, side), side) !== undefined" type="button" class="cdl-plus" :class="{ 'cdl-plus-left': side === 'old' }" :data-pick="pickKey(splitCellOf(splitRows[entry.index]!, side)!, side)" aria-keyshortcuts="Shift+ArrowUp Shift+ArrowDown" :aria-label="commentLabel(splitCellOf(splitRows[entry.index]!, side)!)" @click.stop="commentOn(splitCellOf(splitRows[entry.index]!, side)!, side)" />
            </span>
            <span class="cdl-code cdl-scode" :class="[side === 'old' ? 'cdl-left' : undefined, splitCellOf(splitRows[entry.index]!, side) ? `is-${splitCellOf(splitRows[entry.index]!, side)!.kind}` : 'is-empty', { 'is-marked': isMarked(splitCellOf(splitRows[entry.index]!, side), side) }]" :data-line="cellNo(splitCellOf(splitRows[entry.index]!, side), side)"><DiffCodeSegments v-if="splitCellOf(splitRows[entry.index]!, side)" :segments="segmentsOf(splitCellOf(splitRows[entry.index]!, side)!, side)" /></span>
          </template>
        </div>
        <Transition v-if="rowHasCommentTransition(entry.index)" appear v-bind="boxSlide">
          <ChangesCommentBox
            v-if="rowIsCommentTarget(entry.index)"
            :class="{ 'cdl-cbox-split': layout === 'split' }"
            v-bind="commentBoxProps"
            @update-draft="emit('updateCommentDraft', $event)"
            @submit="emit('submitComment')"
            @cancel="emit('cancelComment')"
          />
        </Transition>
      </template>
      <div v-if="activeWindow.spaceAfter > 0" class="cdl-vspace" aria-hidden="true" :style="activeWindow.spaceAfterStyle" />
    </div>
    <div
      v-if="layout === 'split' && !wrap && (sideScroll.oldScrollable || sideScroll.newScrollable)"
      class="cdl-hscrolls"
      aria-hidden="true"
    >
      <span />
      <div v-if="sideScroll.oldScrollable" ref="oldBarEl" class="cdl-hscroll" @scroll.passive="onBarScroll('old', $event)">
        <div class="cdl-hscroll-spacer" :style="{ width: `${sideScroll.oldWidth}px` }" />
      </div>
      <span v-else />
      <span />
      <div v-if="sideScroll.newScrollable" ref="newBarEl" class="cdl-hscroll" @scroll.passive="onBarScroll('new', $event)">
        <div class="cdl-hscroll-spacer" :style="{ width: `${sideScroll.newWidth}px` }" />
      </div>
      <span v-else />
    </div>
  </div>
</template>

<style scoped>
.cdl {
  overflow-x: auto;
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  line-height: 20px;
  --cdl-number: calc(var(--cdl-digits) * 1ch + var(--space-2));
  --cdl-lane: 24px;
}
.cdl-rows {
  min-width: max-content;
}
.cdl-wrap .cdl-rows {
  min-width: 0;
}
.cdl-vspace {
  grid-column: 1 / -1;
  pointer-events: none;
  overflow-anchor: none;
}
.cdl-hwidth {
  height: 0;
  pointer-events: none;
  overflow-anchor: none;
}
.cdl-split {
  overflow-x: hidden;
}
.cdl-split .cdl-rows,
.cdl-hscrolls {
  display: grid;
  grid-template-columns: repeat(2, calc(var(--cdl-number) + var(--cdl-lane)) minmax(0, 1fr));
  width: 100%;
  min-width: 0;
}
.cdl-split:not(.cdl-wrap) .cdl-code {
  overflow-x: auto;
  scrollbar-width: none;
}
.cdl-split:not(.cdl-wrap) .cdl-code::-webkit-scrollbar {
  display: none;
}
.cdl-hscroll {
  overflow-x: auto;
  overflow-y: hidden;
  height: 12px;
}
.cdl-hscroll-spacer {
  height: 1px;
}
.cdl-row {
  display: grid;
  grid-template-columns: calc(var(--cdl-number) + var(--space-1)) calc(var(--cdl-number) + var(--cdl-lane)) 16px minmax(0, 1fr);
  position: relative;
}
.cdl-gut {
  color: var(--color-text-faint);
  text-align: right;
  padding-right: var(--cdl-lane);
  user-select: none;
  font-family: var(--font-ui);
  font-variant-numeric: tabular-nums;
  position: relative;
  background: var(--color-bg);
}
.cdl-row .cdl-gut {
  position: sticky;
}
.cdl-row .cdl-old {
  left: 0;
  padding-right: 0;
}
.cdl-row .cdl-new {
  left: calc(var(--cdl-number) + var(--space-1));
}
.cdl-marker {
  user-select: none;
  color: var(--color-text-quaternary);
  text-align: center;
}
.cdl-code {
  white-space: pre;
  padding-right: 16px;
  min-width: 0;
  contain: style;
}
.cdl-wrap .cdl-code {
  white-space: pre-wrap;
  word-break: break-word;
}
.cdl-row.is-add,
.cdl-code.is-add {
  background: var(--color-diff-add-bg);
}
.cdl-row.is-add .cdl-gut,
.cdl-gut.is-add {
  background: linear-gradient(color-mix(in srgb, var(--color-diff-add-bg) 82%, transparent) 0 0), var(--color-bg);
}
.cdl-row.is-add .cdl-marker {
  color: var(--color-diff-add-fg);
}
.cdl-row.is-del,
.cdl-code.is-del {
  background: var(--color-diff-del-bg);
}
.cdl-row.is-del .cdl-gut,
.cdl-gut.is-del {
  background: linear-gradient(color-mix(in srgb, var(--color-diff-del-bg) 82%, transparent) 0 0), var(--color-bg);
}
.cdl-row.is-del .cdl-marker {
  color: var(--color-diff-del-fg);
}
.cdl-code :deep(mark) {
  background: color-mix(in srgb, var(--color-diff-add-fg) 22%, transparent);
  color: color-mix(in srgb, var(--cdl-token, var(--color-text-strong)) 58%, var(--color-text-strong));
  border-radius: 2px;
  padding: 0 1px;
  margin: 0 -1px;
}
.cdl-code.is-del :deep(mark),
.cdl-row.is-del .cdl-code :deep(mark) {
  background: color-mix(in srgb, var(--color-diff-del-fg) 22%, transparent);
}
.cdl-plus {
  position: absolute;
  right: 2px;
  top: 1px;
  width: 18px;
  height: 18px;
  border: none;
  border-radius: var(--radius-xs);
  background: var(--color-accent);
  color: var(--color-text-on-accent);
  display: inline-grid;
  place-items: center;
  padding: 0;
  cursor: pointer;
  opacity: 0;
  z-index: 3;
}
.cdl-plus::before,
.cdl-plus::after {
  content: '';
  grid-area: 1 / 1;
  background: currentColor;
  border-radius: 1px;
}
.cdl-plus::before {
  width: 10px;
  height: 1.5px;
}
.cdl-plus::after {
  width: 1.5px;
  height: 10px;
}
.cdl-plus:hover {
  background: var(--color-accent-hover);
}
.cdl-row:hover .cdl-plus,
.cdl-srow .cdl-gut:hover .cdl-plus,
.cdl-srow .cdl-gut:has(+ .cdl-scode:hover) .cdl-plus,
.cdl-plus:focus-visible {
  opacity: 1;
}
.cp-list[data-picking] .cdl-gut .cdl-plus {
  opacity: 0;
}
.cp-list .cdl-gut[data-pick-head] .cdl-plus {
  opacity: 1;
}
.cp-list[data-picking] .cdl-code {
  user-select: none;
}
.cdl :is(.is-marked, [data-marking]):is(.cdl-gut, .cdl-code),
.cdl .cdl-row.is-marked > :is(.cdl-gut, .cdl-marker, .cdl-code),
.cdl .cdl-row[data-marking] > :is(.cdl-gut, .cdl-marker, .cdl-code) {
  box-shadow: inset 0 0 0 100vmax color-mix(in srgb, var(--color-accent) 18%, transparent);
}
.cdl-srow {
  display: grid;
  grid-column: 1 / -1;
  grid-template-columns: subgrid;
}
.cdl-srow .cdl-code {
  padding-left: 2px;
}
.cdl-srow .cdl-left {
  border-right: 1px solid var(--color-line);
}
.cdl-split .cdl-rows {
  background: repeating-linear-gradient(135deg, var(--color-bg) 0 5px, var(--color-surface) 5px 6px);
}
.cdl-srow .is-context,
.cdl-cbox-split {
  background: var(--color-bg);
}
.cdl-srow .cdl-code.is-add {
  background: linear-gradient(var(--color-diff-add-bg) 0 0), var(--color-bg);
}
.cdl-srow .cdl-code.is-del {
  background: linear-gradient(var(--color-diff-del-bg) 0 0), var(--color-bg);
}
.cdl-srow .is-empty {
  background: none;
}
.cdl-cbox-split {
  grid-column: 1 / -1;
}
@media (prefers-reduced-motion: no-preference) {
  .cdl-plus {
    transition: opacity var(--duration-fast) var(--ease-out);
  }
}
</style>
