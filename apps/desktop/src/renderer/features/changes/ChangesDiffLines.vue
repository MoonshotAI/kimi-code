<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { DiffViewLine } from '../../core/client/types';
import { buildLineSegments, type DiffTextSegment } from './diffSegments';
import {
  buildSplitRows,
  buildUnifiedRows,
  computeLineWordMarks,
  type ChangeHunk,
  type DiffCell,
  type DiffLayout,
  type DiffTextRange,
  type SplitDiffRow,
  type UnifiedDiffRow,
} from './diffModel';
import type { HighlightToken } from '../lib/shikiHighlighter';
import type { DiffSide, DiffTokensLookup } from './useDiffHighlighter';
import ChangesCommentBox from './ChangesCommentBox.vue';
import { CommentSessionKey } from './commentSession';
import { lineKey, pickKey, rangeLabel, targetOf, type CommentPick, type DiffCommentTarget } from './commentRange';
import { prefersReducedMotion, useSlide } from './changesMotion';
import { CHANGES_DEFAULT_ROW_HEIGHT, type CardViewportSlice } from './changesViewport';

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
  },
};

const isVirtualized = computed(() => props.viewportSlice !== undefined);

const unifiedData = computed<{ rows: UnifiedDiffRow[]; partners: WeakMap<DiffCell, string> }>(() => {
  if (props.layout !== 'unified') return { rows: [], partners: new WeakMap() };
  const eagerMarks = props.wordHighlight && !isVirtualized.value;
  const rows = buildUnifiedRows(props.hunk, { wordHighlight: eagerMarks, hideWhitespace: props.hideWhitespace });
  const partners = new WeakMap<DiffCell, string>();
  if (props.wordHighlight && !eagerMarks) {
    let i = 0;
    while (i < rows.length) {
      if (rows[i]!.kind !== 'del') {
        i++;
        continue;
      }
      const dels: UnifiedDiffRow[] = [];
      while (i < rows.length && rows[i]!.kind === 'del') dels.push(rows[i++]!);
      const adds: UnifiedDiffRow[] = [];
      while (i < rows.length && rows[i]!.kind === 'add') adds.push(rows[i++]!);
      const count = Math.min(dels.length, adds.length);
      for (let k = 0; k < count; k++) {
        partners.set(dels[k]!, adds[k]!.text);
        partners.set(adds[k]!, dels[k]!.text);
      }
    }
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

function commentLabel(cell: DiffCell): string {
  return cell.kind === 'del' ? t('diff.commentOnDeletedLine', { line: cell.oldNo }) : t('diff.commentOnLine', { line: cell.newNo });
}

// Virtualization state
const rowHeight = shallowRef(CHANGES_DEFAULT_ROW_HEIGHT);
const charsPerLine = shallowRef(60);
const measuredWrapHeights = new Map<string, number>();
const wrapHeightVersion = shallowRef(0);
let lastWrapWidth = 0;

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
  const offsets = new Array<number>(count + 1);
  offsets[0] = 0;
  for (let i = 0; i < count; i++) {
    offsets[i + 1] = offsets[i]! + estimateWrappedHeight(i);
  }
  return offsets;
});

function findOffsetIndex(offsets: readonly number[], y: number): number {
  let lo = 0;
  let hi = offsets.length - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if (offsets[mid]! <= y) lo = mid;
    else hi = mid - 1;
  }
  return Math.max(0, lo);
}

interface VirtualRowEntry<T> {
  readonly row: T;
  readonly index: number;
  readonly gapBefore: number;
}

function collectPinnedIndices(count: number): Set<number> {
  const pinned = new Set<number>();
  if (count === 0) return pinned;
  const target = props.commentTarget;
  const pick = props.pinnedPickKey;
  if (target === null && pick === null) return pinned;
  if (props.layout === 'unified') {
    const rows = unifiedRows.value;
    for (let i = 0; i < count; i++) {
      const row = rows[i]!;
      if (target !== null && isCommentTarget(row.oldNo, row.newNo)) pinned.add(i);
      if (pick !== null && pickKey(row, 'unified') === pick) pinned.add(i);
    }
  } else {
    const rows = splitRows.value;
    for (let i = 0; i < count; i++) {
      const row = rows[i]!;
      if (target !== null && isCommentTarget(row.left?.oldNo, row.right?.newNo)) pinned.add(i);
      if (pick !== null && ((row.left && pickKey(row.left, 'old') === pick) || (row.right && pickKey(row.right, 'new') === pick))) {
        pinned.add(i);
      }
    }
  }
  return pinned;
}

function computeVirtualWindow<T>(rows: readonly T[]): {
  spaceBefore: number;
  spaceBeforeStyle: Readonly<{ height: string }> | undefined;
  entries: readonly VirtualRowEntry<T>[];
  spaceAfter: number;
  spaceAfterStyle: Readonly<{ height: string }> | undefined;
  totalHeight: number;
} {
  const count = rows.length;
  if (count === 0) {
    return {
      spaceBefore: 0,
      spaceBeforeStyle: undefined,
      entries: [],
      spaceAfter: 0,
      spaceAfterStyle: undefined,
      totalHeight: 0,
    };
  }
  const offsets = wrapOffsets.value;
  const fixedH = rowHeight.value;
  const totalHeight = offsets ? offsets[count]! : count * fixedH;
  const offsetOf = (idx: number): number => (offsets ? offsets[idx]! : idx * fixedH);

  const chosen = collectPinnedIndices(count);
  const slice = props.viewportSlice;
  if (slice !== null && slice !== undefined && slice.endY > slice.startY) {
    const first = offsets
      ? findOffsetIndex(offsets, slice.startY)
      : Math.max(0, Math.floor(slice.startY / fixedH));
    const last = offsets
      ? Math.min(count - 1, findOffsetIndex(offsets, slice.endY) + 1)
      : Math.min(count - 1, Math.ceil(slice.endY / fixedH));
    for (let i = first; i <= last; i++) chosen.add(i);
  }

  if (chosen.size === 0) {
    return {
      spaceBefore: 0,
      spaceBeforeStyle: undefined,
      entries: [],
      spaceAfter: totalHeight,
      spaceAfterStyle: totalHeight > 0 ? { height: `${totalHeight}px` } : undefined,
      totalHeight,
    };
  }

  const sorted = [...chosen].sort((a, b) => a - b);
  const entries: VirtualRowEntry<T>[] = [];
  let spaceBefore = 0;
  let prevEnd = 0;
  for (let i = 0; i < sorted.length; i++) {
    const idx = sorted[i]!;
    const start = offsetOf(idx);
    const gap = Math.max(0, start - prevEnd);
    if (i === 0) {
      spaceBefore = gap;
      entries.push({ row: rows[idx]!, index: idx, gapBefore: 0 });
    } else {
      entries.push({ row: rows[idx]!, index: idx, gapBefore: gap });
    }
    prevEnd = offsetOf(idx + 1);
  }
  const spaceAfter = Math.max(0, totalHeight - prevEnd);
  return {
    spaceBefore,
    spaceBeforeStyle: spaceBefore > 0 ? { height: `${spaceBefore}px` } : undefined,
    entries,
    spaceAfter,
    spaceAfterStyle: spaceAfter > 0 ? { height: `${spaceAfter}px` } : undefined,
    totalHeight,
  };
}

const unifiedVirtual = computed(() =>
  props.layout === 'unified' && isVirtualized.value ? computeVirtualWindow(unifiedRows.value) : null,
);
const splitVirtual = computed(() =>
  props.layout === 'split' && isVirtualized.value ? computeVirtualWindow(splitRows.value) : null,
);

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

const rowsEl = ref<HTMLElement>();
const oldBarEl = ref<HTMLElement>();
const newBarEl = ref<HTMLElement>();
const sideScroll = ref({ oldWidth: 0, newWidth: 0, oldScrollable: false, newScrollable: false });
const savedScrollLeft = { old: 0, new: 0 };

function sideCells(side: DiffSide): HTMLElement[] {
  const root = rowsEl.value;
  if (!root) return [];
  return Array.from(root.querySelectorAll<HTMLElement>(side === 'old' ? '.cdl-code.cdl-left' : '.cdl-code:not(.cdl-left)'));
}

function measureSideScroll(): void {
  if (props.layout !== 'split' || props.wrap) return;
  const measure = (side: DiffSide, prevWidth: number): { width: number; scrollable: boolean } => {
    let width = prevWidth;
    let client = 0;
    for (const el of sideCells(side)) {
      if (el.scrollWidth > width) width = el.scrollWidth;
      if (el.clientWidth > client) client = el.clientWidth;
    }
    return { width, scrollable: client > 0 && width > client + 1 };
  };
  const oldM = measure('old', isVirtualized.value ? sideScroll.value.oldWidth : 0);
  const newM = measure('new', isVirtualized.value ? sideScroll.value.newWidth : 0);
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

let fixedRowHeightMeasured = false;

function measureMountedRows(): void {
  const root = rowsEl.value;
  if (!root || !isVirtualized.value) return;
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
  const width = root.clientWidth;
  if (width > 0) {
    const codeWidth = props.layout === 'split' ? Math.max(80, width / 2 - 80) : Math.max(120, width - 110);
    const nextCpl = Math.max(16, Math.floor(codeWidth / 7.5));
    if (Math.abs(width - lastWrapWidth) > 4) {
      lastWrapWidth = width;
      measuredWrapHeights.clear();
      charsPerLine.value = nextCpl;
      wrapHeightVersion.value++;
    }
  }
  let changed = false;
  for (const el of root.querySelectorAll<HTMLElement>('[data-vkey]')) {
    const key = el.dataset.vkey;
    const h = el.offsetHeight;
    if (key === undefined || h <= 0) continue;
    const prev = measuredWrapHeights.get(key);
    if (prev === undefined || Math.abs(prev - h) > 0.5) {
      measuredWrapHeights.set(key, h);
      changed = true;
    }
  }
  if (changed) wrapHeightVersion.value++;
}

watch(
  () => {
    const active = props.layout === 'unified' ? unifiedVirtual.value : splitVirtual.value;
    return active?.totalHeight ?? -1;
  },
  (height) => {
    if (height >= 0 && props.wrap) emit('heightChange', height);
  },
);

let rowsObserver: ResizeObserver | undefined;
onMounted(() => {
  if (typeof ResizeObserver !== 'undefined') {
    rowsObserver = new ResizeObserver(() => {
      if (props.layout === 'split' && !props.wrap) measureSideScroll();
      if (props.wrap || !fixedRowHeightMeasured) measureMountedRows();
    });
    if (rowsEl.value) rowsObserver.observe(rowsEl.value);
  }
  void document.fonts?.ready.then(() => {
    fixedRowHeightMeasured = false;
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
    leavingCommentKey.value = null;
    measuredWrapHeights.clear();
    savedScrollLeft.old = 0;
    savedScrollLeft.new = 0;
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
  () => [
    unifiedVirtual.value?.entries.length ?? -1,
    unifiedVirtual.value?.entries[0]?.index ?? -1,
    splitVirtual.value?.entries.length ?? -1,
    splitVirtual.value?.entries[0]?.index ?? -1,
  ] as const,
  () => {
    if (props.layout === 'split' && !props.wrap) {
      measureSideScroll();
      restoreSplitScrollLeft();
    }
    if (props.wrap || !fixedRowHeightMeasured) {
      measureMountedRows();
    }
  },
  { flush: 'post' },
);

onBeforeUnmount(() => rowsObserver?.disconnect());
</script>

<template>
  <div class="cdl" :class="{ 'cdl-wrap': wrap, 'cdl-split': layout === 'split' }" :style="rootStyle">
    <div ref="rowsEl" class="cdl-rows" @scroll.capture.passive="onRowsScrollCapture">
      <div
        v-if="hwidthStyle"
        class="cdl-hwidth"
        aria-hidden="true"
        :style="hwidthStyle"
      />
      <template v-if="layout === 'unified'">
        <template v-if="unifiedVirtual">
          <div v-if="unifiedVirtual.spaceBefore > 0" class="cdl-vspace" aria-hidden="true" :style="unifiedVirtual.spaceBeforeStyle" />
          <template v-for="entry in unifiedVirtual.entries" :key="entry.row.key">
            <div v-if="entry.gapBefore > 0" class="cdl-vspace" aria-hidden="true" :style="{ height: `${entry.gapBefore}px` }" />
            <div
              class="cdl-row"
              :class="[`is-${entry.row.kind}`, { 'is-marked': isMarked(entry.row) }]"
              :data-line="entry.row.newNo ?? entry.row.oldNo"
              :data-vkey="wrap ? entry.row.key : undefined"
            >
              <span class="cdl-gut cdl-old">{{ entry.row.oldNo ?? '' }}</span>
              <span class="cdl-gut cdl-new">
                {{ entry.row.newNo ?? '' }}
                <button
                  v-if="(entry.row.newNo ?? entry.row.oldNo) !== undefined"
                  type="button"
                  class="cdl-plus"
                  :data-pick="pickKey(entry.row, 'unified')"
                  aria-keyshortcuts="Shift+ArrowUp Shift+ArrowDown"
                  :aria-label="commentLabel(entry.row)"
                  @click.stop="commentOn(entry.row, entry.row.kind === 'del' ? 'old' : 'new')"
                ><svg class="kw-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12.0684 2.03418C12.5654 2.03421 12.9687 2.43755 12.9688 2.93457V11.0996H21.0654C21.5625 11.0996 21.9658 11.503 21.9658 12C21.9658 12.497 21.5625 12.9004 21.0654 12.9004H12.9688V21.0654C12.9687 21.5624 12.5654 21.9658 12.0684 21.9658C11.5713 21.9658 11.168 21.5625 11.168 21.0654V12.9004H2.93457C2.43751 12.9004 2.03418 12.4971 2.03418 12C2.03418 11.5029 2.43751 11.0996 2.93457 11.0996H11.168V2.93457C11.168 2.43753 11.5713 2.03418 12.0684 2.03418Z" fill="currentColor" /></svg></button>
              </span>
              <span class="cdl-marker" aria-hidden="true">{{ entry.row.kind === 'add' ? '+' : entry.row.kind === 'del' ? '−' : '' }}</span>
              <span class="cdl-code"><template v-for="(seg, si) in segmentsOf(entry.row, entry.row.kind === 'del' ? 'old' : 'new')" :key="si"><mark v-if="seg.marked" :style="seg.color ? markStyleOf(seg.color) : undefined">{{ seg.text }}</mark><span v-else-if="seg.color" :style="colorStyleOf(seg.color)">{{ seg.text }}</span><template v-else>{{ seg.text }}</template></template></span>
            </div>
            <Transition v-if="hasCommentTransition(entry.row.oldNo, entry.row.newNo)" appear v-bind="boxSlide">
              <ChangesCommentBox
                v-if="isCommentTarget(entry.row.oldNo, entry.row.newNo)"
                :file-name="fileName"
                :line="commentTarget?.line ?? 0"
                :deleted="commentTarget?.side === 'old'"
                :range="commentRangeLabel"
                :draft="commentDraft"
                @update-draft="emit('updateCommentDraft', $event)"
                @submit="emit('submitComment')"
                @cancel="emit('cancelComment')"
              />
            </Transition>
          </template>
          <div v-if="unifiedVirtual.spaceAfter > 0" class="cdl-vspace" aria-hidden="true" :style="unifiedVirtual.spaceAfterStyle" />
        </template>

        <template v-else>
          <template v-for="row in unifiedRows" :key="row.key">
            <div class="cdl-row" :class="[`is-${row.kind}`, { 'is-marked': isMarked(row) }]" :data-line="row.newNo ?? row.oldNo">
              <span class="cdl-gut cdl-old">{{ row.oldNo ?? '' }}</span>
              <span class="cdl-gut cdl-new">
                {{ row.newNo ?? '' }}
                <button
                  v-if="(row.newNo ?? row.oldNo) !== undefined"
                  type="button"
                  class="cdl-plus"
                  :data-pick="pickKey(row, 'unified')"
                  aria-keyshortcuts="Shift+ArrowUp Shift+ArrowDown"
                  :aria-label="commentLabel(row)"
                  @click.stop="commentOn(row, row.kind === 'del' ? 'old' : 'new')"
                ><svg class="kw-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12.0684 2.03418C12.5654 2.03421 12.9687 2.43755 12.9688 2.93457V11.0996H21.0654C21.5625 11.0996 21.9658 11.503 21.9658 12C21.9658 12.497 21.5625 12.9004 21.0654 12.9004H12.9688V21.0654C12.9687 21.5624 12.5654 21.9658 12.0684 21.9658C11.5713 21.9658 11.168 21.5625 11.168 21.0654V12.9004H2.93457C2.43751 12.9004 2.03418 12.4971 2.03418 12C2.03418 11.5029 2.43751 11.0996 2.93457 11.0996H11.168V2.93457C11.168 2.43753 11.5713 2.03418 12.0684 2.03418Z" fill="currentColor" /></svg></button>
              </span>
              <span class="cdl-marker" aria-hidden="true">{{ row.kind === 'add' ? '+' : row.kind === 'del' ? '−' : '' }}</span>
              <span class="cdl-code"><template v-for="(seg, si) in segmentsOf(row, row.kind === 'del' ? 'old' : 'new')" :key="si"><mark v-if="seg.marked" :style="seg.color ? markStyleOf(seg.color) : undefined">{{ seg.text }}</mark><span v-else-if="seg.color" :style="colorStyleOf(seg.color)">{{ seg.text }}</span><template v-else>{{ seg.text }}</template></template></span>
            </div>
            <Transition v-if="hasCommentTransition(row.oldNo, row.newNo)" appear v-bind="boxSlide">
              <ChangesCommentBox
                v-if="isCommentTarget(row.oldNo, row.newNo)"
                :file-name="fileName"
                :line="commentTarget?.line ?? 0"
                :deleted="commentTarget?.side === 'old'"
                :range="commentRangeLabel"
                :draft="commentDraft"
                @update-draft="emit('updateCommentDraft', $event)"
                @submit="emit('submitComment')"
                @cancel="emit('cancelComment')"
              />
            </Transition>
          </template>
        </template>
      </template>

      <template v-else>
        <template v-if="splitVirtual">
          <div v-if="splitVirtual.spaceBefore > 0" class="cdl-vspace" aria-hidden="true" :style="splitVirtual.spaceBeforeStyle" />
          <template v-for="entry in splitVirtual.entries" :key="entry.row.key">
            <div v-if="entry.gapBefore > 0" class="cdl-vspace" aria-hidden="true" :style="{ height: `${entry.gapBefore}px` }" />
            <div class="cdl-srow" :data-vkey="wrap ? entry.row.key : undefined">
              <span class="cdl-gut" :class="[entry.row.left ? `is-${entry.row.left.kind}` : 'is-empty', { 'is-marked': isMarked(entry.row.left, 'old') }]">
                {{ cellNo(entry.row.left, 'old') ?? '' }}
                <button
                  v-if="entry.row.left && entry.row.left.oldNo !== undefined"
                  type="button"
                  class="cdl-plus cdl-plus-left"
                  :data-pick="pickKey(entry.row.left, 'old')"
                  aria-keyshortcuts="Shift+ArrowUp Shift+ArrowDown"
                  :aria-label="commentLabel(entry.row.left)"
                  @click.stop="commentOn(entry.row.left, 'old')"
                ><svg class="kw-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12.0684 2.03418C12.5654 2.03421 12.9687 2.43755 12.9688 2.93457V11.0996H21.0654C21.5625 11.0996 21.9658 11.503 21.9658 12C21.9658 12.497 21.5625 12.9004 21.0654 12.9004H12.9688V21.0654C12.9687 21.5624 12.5654 21.9658 12.0684 21.9658C11.5713 21.9658 11.168 21.5625 11.168 21.0654V12.9004H2.93457C2.43751 12.9004 2.03418 12.4971 2.03418 12C2.03418 11.5029 2.43751 11.0996 2.93457 11.0996H11.168V2.93457C11.168 2.43753 11.5713 2.03418 12.0684 2.03418Z" fill="currentColor" /></svg></button>
              </span>
              <span class="cdl-code cdl-scode cdl-left" :class="[entry.row.left ? `is-${entry.row.left.kind}` : 'is-empty', { 'is-marked': isMarked(entry.row.left, 'old') }]" :data-line="cellNo(entry.row.left, 'old')"><template v-if="entry.row.left"><template v-for="(seg, si) in segmentsOf(entry.row.left, 'old')" :key="si"><mark v-if="seg.marked" :style="seg.color ? markStyleOf(seg.color) : undefined">{{ seg.text }}</mark><span v-else-if="seg.color" :style="colorStyleOf(seg.color)">{{ seg.text }}</span><template v-else>{{ seg.text }}</template></template></template></span>
              <span class="cdl-gut cdl-right-gut" :class="[entry.row.right ? `is-${entry.row.right.kind}` : 'is-empty', { 'is-marked': isMarked(entry.row.right, 'new') }]">
                {{ cellNo(entry.row.right, 'new') ?? '' }}
                <button
                  v-if="entry.row.right && entry.row.right.newNo !== undefined"
                  type="button"
                  class="cdl-plus"
                  :data-pick="pickKey(entry.row.right, 'new')"
                  aria-keyshortcuts="Shift+ArrowUp Shift+ArrowDown"
                  :aria-label="commentLabel(entry.row.right)"
                  @click.stop="commentOn(entry.row.right, 'new')"
                ><svg class="kw-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12.0684 2.03418C12.5654 2.03421 12.9687 2.43755 12.9688 2.93457V11.0996H21.0654C21.5625 11.0996 21.9658 11.503 21.9658 12C21.9658 12.497 21.5625 12.9004 21.0654 12.9004H12.9688V21.0654C12.9687 21.5624 12.5654 21.9658 12.0684 21.9658C11.5713 21.9658 11.168 21.5625 11.168 21.0654V12.9004H2.93457C2.43751 12.9004 2.03418 12.4971 2.03418 12C2.03418 11.5029 2.43751 11.0996 2.93457 11.0996H11.168V2.93457C11.168 2.43753 11.5713 2.03418 12.0684 2.03418Z" fill="currentColor" /></svg></button>
              </span>
              <span class="cdl-code cdl-scode" :class="[entry.row.right ? `is-${entry.row.right.kind}` : 'is-empty', { 'is-marked': isMarked(entry.row.right, 'new') }]" :data-line="cellNo(entry.row.right, 'new')"><template v-if="entry.row.right"><template v-for="(seg, si) in segmentsOf(entry.row.right, 'new')" :key="si"><mark v-if="seg.marked" :style="seg.color ? markStyleOf(seg.color) : undefined">{{ seg.text }}</mark><span v-else-if="seg.color" :style="colorStyleOf(seg.color)">{{ seg.text }}</span><template v-else>{{ seg.text }}</template></template></template></span>
            </div>
            <Transition v-if="hasCommentTransition(entry.row.left?.oldNo, entry.row.right?.newNo)" appear v-bind="boxSlide">
              <ChangesCommentBox
                v-if="isCommentTarget(entry.row.left?.oldNo, entry.row.right?.newNo)"
                class="cdl-cbox-split"
                :file-name="fileName"
                :line="commentTarget?.line ?? 0"
                :deleted="commentTarget?.side === 'old'"
                :range="commentRangeLabel"
                :draft="commentDraft"
                @update-draft="emit('updateCommentDraft', $event)"
                @submit="emit('submitComment')"
                @cancel="emit('cancelComment')"
              />
            </Transition>
          </template>
          <div v-if="splitVirtual.spaceAfter > 0" class="cdl-vspace" aria-hidden="true" :style="splitVirtual.spaceAfterStyle" />
        </template>

        <template v-else>
          <template v-for="row in splitRows" :key="row.key">
            <div class="cdl-srow">
              <span class="cdl-gut" :class="[row.left ? `is-${row.left.kind}` : 'is-empty', { 'is-marked': isMarked(row.left, 'old') }]">
                {{ cellNo(row.left, 'old') ?? '' }}
                <button
                  v-if="row.left && row.left.oldNo !== undefined"
                  type="button"
                  class="cdl-plus cdl-plus-left"
                  :data-pick="pickKey(row.left, 'old')"
                  aria-keyshortcuts="Shift+ArrowUp Shift+ArrowDown"
                  :aria-label="commentLabel(row.left)"
                  @click.stop="commentOn(row.left, 'old')"
                ><svg class="kw-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12.0684 2.03418C12.5654 2.03421 12.9687 2.43755 12.9688 2.93457V11.0996H21.0654C21.5625 11.0996 21.9658 11.503 21.9658 12C21.9658 12.497 21.5625 12.9004 21.0654 12.9004H12.9688V21.0654C12.9687 21.5624 12.5654 21.9658 12.0684 21.9658C11.5713 21.9658 11.168 21.5625 11.168 21.0654V12.9004H2.93457C2.43751 12.9004 2.03418 12.4971 2.03418 12C2.03418 11.5029 2.43751 11.0996 2.93457 11.0996H11.168V2.93457C11.168 2.43753 11.5713 2.03418 12.0684 2.03418Z" fill="currentColor" /></svg></button>
              </span>
              <span class="cdl-code cdl-scode cdl-left" :class="[row.left ? `is-${row.left.kind}` : 'is-empty', { 'is-marked': isMarked(row.left, 'old') }]" :data-line="cellNo(row.left, 'old')"><template v-if="row.left"><template v-for="(seg, si) in segmentsOf(row.left, 'old')" :key="si"><mark v-if="seg.marked" :style="seg.color ? markStyleOf(seg.color) : undefined">{{ seg.text }}</mark><span v-else-if="seg.color" :style="colorStyleOf(seg.color)">{{ seg.text }}</span><template v-else>{{ seg.text }}</template></template></template></span>
              <span class="cdl-gut cdl-right-gut" :class="[row.right ? `is-${row.right.kind}` : 'is-empty', { 'is-marked': isMarked(row.right, 'new') }]">
                {{ cellNo(row.right, 'new') ?? '' }}
                <button
                  v-if="row.right && row.right.newNo !== undefined"
                  type="button"
                  class="cdl-plus"
                  :data-pick="pickKey(row.right, 'new')"
                  aria-keyshortcuts="Shift+ArrowUp Shift+ArrowDown"
                  :aria-label="commentLabel(row.right)"
                  @click.stop="commentOn(row.right, 'new')"
                ><svg class="kw-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12.0684 2.03418C12.5654 2.03421 12.9687 2.43755 12.9688 2.93457V11.0996H21.0654C21.5625 11.0996 21.9658 11.503 21.9658 12C21.9658 12.497 21.5625 12.9004 21.0654 12.9004H12.9688V21.0654C12.9687 21.5624 12.5654 21.9658 12.0684 21.9658C11.5713 21.9658 11.168 21.5625 11.168 21.0654V12.9004H2.93457C2.43751 12.9004 2.03418 12.4971 2.03418 12C2.03418 11.5029 2.43751 11.0996 2.93457 11.0996H11.168V2.93457C11.168 2.43753 11.5713 2.03418 12.0684 2.03418Z" fill="currentColor" /></svg></button>
              </span>
              <span class="cdl-code cdl-scode" :class="[row.right ? `is-${row.right.kind}` : 'is-empty', { 'is-marked': isMarked(row.right, 'new') }]" :data-line="cellNo(row.right, 'new')"><template v-if="row.right"><template v-for="(seg, si) in segmentsOf(row.right, 'new')" :key="si"><mark v-if="seg.marked" :style="seg.color ? markStyleOf(seg.color) : undefined">{{ seg.text }}</mark><span v-else-if="seg.color" :style="colorStyleOf(seg.color)">{{ seg.text }}</span><template v-else>{{ seg.text }}</template></template></template></span>
            </div>
            <Transition v-if="hasCommentTransition(row.left?.oldNo, row.right?.newNo)" appear v-bind="boxSlide">
              <ChangesCommentBox
                v-if="isCommentTarget(row.left?.oldNo, row.right?.newNo)"
                class="cdl-cbox-split"
                :file-name="fileName"
                :line="commentTarget?.line ?? 0"
                :deleted="commentTarget?.side === 'old'"
                :range="commentRangeLabel"
                :draft="commentDraft"
                @update-draft="emit('updateCommentDraft', $event)"
                @submit="emit('submitComment')"
                @cancel="emit('cancelComment')"
              />
            </Transition>
          </template>
        </template>
      </template>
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
.cdl-code mark {
  background: color-mix(in srgb, var(--color-diff-add-fg) 22%, transparent);
  color: color-mix(in srgb, var(--cdl-token, var(--color-text-strong)) 58%, var(--color-text-strong));
  border-radius: 2px;
  padding: 0 1px;
  margin: 0 -1px;
}
.cdl-code.is-del mark,
.cdl-row.is-del .cdl-code mark {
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
