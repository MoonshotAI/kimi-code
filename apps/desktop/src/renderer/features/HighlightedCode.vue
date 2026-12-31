<script setup lang="ts">
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, shallowRef, watch, nextTick } from 'vue';
import { useIsDark } from '../core/composables';
import { codeLanguageFromPath, isEditableTarget, logWarn } from '../core/lib';
import { splitLines } from '../core/client';
import type { DiffFullTexts } from '../core/client';
import type { DiffViewLine } from '../core/client/types';
import { registerSelectionTextExtractor } from '../client/lib/quoteSelection';
import {
  highlightBlocks,
  type HighlightBlockInput,
  type HighlightJobHandle,
  type HighlightToken,
  type ShikiTheme,
} from './lib/shikiHighlighter';
import {
  addPinnedSelectionRows,
  buildFullWindow,
  buildVirtualWindow,
  computeHysteresisViewport,
  hasDisplayNoneAncestor,
  measureFontMetrics,
  syncBaseRowHeight,
  useFontScale,
  useSelectionPinning,
  type HysteresisViewport,
  type VirtualWindowResult,
} from './lib/virtualWindow';

const HL_VIRTUALIZE_MIN_ROWS = 120;
const HL_OVERSCAN_PX = 800;
const HL_REFILL_MARGIN_PX = 360;
const HL_DEFAULT_ROW_HEIGHT = 20;

const props = withDefaults(
  defineProps<{
    code?: string | string[];
    lines?: DiffViewLine[];
    path?: string;
    lineNumbers?: boolean | number[];
    framed?: boolean;
    fullTexts?: DiffFullTexts | null;
    lineClass?: (lineNo: number) => Record<string, boolean> | undefined;
    wrap?: boolean;
    boldWords?: readonly string[];
    targetLine?: number;
    virtualize?: boolean;
    expectedMaxLine?: number;
  }>(),
  {
    code: undefined,
    lines: undefined,
    path: undefined,
    lineNumbers: false,
    framed: true,
    fullTexts: null,
    lineClass: undefined,
    wrap: false,
    boldWords: undefined,
    targetLine: undefined,
    virtualize: false,
    expectedMaxLine: undefined,
  },
);

const isDark = useIsDark();
const language = computed(() => codeLanguageFromPath(props.path));
const isDiff = computed(() => props.lines !== undefined);
const showDiffGutter = computed(() => props.lineNumbers === true && isDiff.value);
const showOldGutter = computed(() => (props.lines ?? []).some((l) => l.oldNo !== undefined));
const showNewGutter = computed(() => (props.lines ?? []).some((l) => l.newNo !== undefined));
const plainGutter = computed(() => (Array.isArray(props.lineNumbers) ? props.lineNumbers : null));

const plainRows = computed(() => (Array.isArray(props.code) ? props.code : splitLines(props.code ?? '')));
const totalRows = computed(() => (isDiff.value ? (props.lines?.length ?? 0) : plainRows.value.length));

const diffLineLists = computed<{ before: string[]; after: string[] } | null>(() => {
  const lines = props.lines;
  if (!lines) return null;
  if (props.fullTexts) {
    return {
      before: props.fullTexts.before ? props.fullTexts.before.split('\n') : [],
      after: props.fullTexts.after ? props.fullTexts.after.split('\n') : [],
    };
  }
  const before: string[] = [];
  const after: string[] = [];
  for (const l of lines) {
    if (l.oldNo !== undefined) before.push(l.text);
    if (l.newNo !== undefined) after.push(l.text);
  }
  return { before, after };
});

// Plain non-reactive token storage + single shallowRef version counter to avoid deep Vue proxies.
let plainTokenRows: Array<readonly HighlightToken[] | undefined> = [];
let beforeTokenRows: Array<readonly HighlightToken[] | undefined> = [];
let afterTokenRows: Array<readonly HighlightToken[] | undefined> = [];
const tokenVersion = shallowRef(0);

function clearTokens(): void {
  const had = plainTokenRows.length > 0 || beforeTokenRows.length > 0 || afterTokenRows.length > 0;
  plainTokenRows = [];
  beforeTokenRows = [];
  afterTokenRows = [];
  if (had) tokenVersion.value++;
}

const HIGHLIGHT_INTERVAL_MS = 200;
let throttleTimer: ReturnType<typeof setTimeout> | null = null;
let lastHighlightAt = 0;
let activeJob: HighlightJobHandle | null = null;
let highlightComplete = false;
let ticket = 0;

function cancelHighlight(): void {
  ticket++;
  if (throttleTimer !== null) {
    clearTimeout(throttleTimer);
    throttleTimer = null;
  }
  if (activeJob !== null) {
    activeJob.cancel();
    activeJob = null;
  }
}

function highlight(): void {
  cancelHighlight();
  const mine = ticket;
  lastHighlightAt = Date.now();
  highlightComplete = false;
  const lang = language.value;
  const path = props.path;
  if (!lang) {
    clearTokens();
    highlightComplete = true;
    return;
  }

  const theme: ShikiTheme = isDark.value ? 'github-dark' : 'github-light';
  const blocks: HighlightBlockInput[] = [];
  const lists = diffLineLists.value;
  if (lists) {
    if (lists.after.length > 0) blocks.push({ key: 'after', lines: lists.after });
    if (lists.before.length > 0) blocks.push({ key: 'before', lines: lists.before });
  } else if (plainRows.value.length > 0) {
    blocks.push({ key: 'plain', lines: plainRows.value });
  }

  if (blocks.length === 0) {
    clearTokens();
    highlightComplete = true;
    return;
  }

  const nextPlain: Array<readonly HighlightToken[] | undefined> = [];
  const nextBefore: Array<readonly HighlightToken[] | undefined> = [];
  const nextAfter: Array<readonly HighlightToken[] | undefined> = [];
  const mergeAdjacent = !props.boldWords || props.boldWords.length === 0;

  activeJob = highlightBlocks({
    lang,
    theme,
    blocks,
    priority: 2,
    mergeAdjacent,
    onChunk: (key, startLine, chunkTokens) => {
      if (mine !== ticket) return;
      if (key === 'plain') {
        for (let i = 0; i < chunkTokens.length; i++) nextPlain[startLine + i] = chunkTokens[i];
        plainTokenRows = nextPlain;
      } else if (key === 'before') {
        for (let i = 0; i < chunkTokens.length; i++) nextBefore[startLine + i] = chunkTokens[i];
        beforeTokenRows = nextBefore;
      } else {
        for (let i = 0; i < chunkTokens.length; i++) nextAfter[startLine + i] = chunkTokens[i];
        afterTokenRows = nextAfter;
      }
      tokenVersion.value++;
    },
    onDone: () => {
      if (mine !== ticket) return;
      activeJob = null;
      highlightComplete = true;
    },
    onError: (error) => {
      if (mine !== ticket) return;
      activeJob = null;
      clearTokens();
      logWarn('code highlight failed', { lang, path, error });
    },
  });
}

function scheduleHighlight(): void {
  if (throttleTimer !== null) return;
  const wait = Math.max(0, HIGHLIGHT_INTERVAL_MS - (Date.now() - lastHighlightAt));
  throttleTimer = setTimeout(() => {
    throttleTimer = null;
    highlight();
  }, wait);
}

watch(
  () => [props.code, props.lines] as const,
  () => {
    if (activeJob !== null) {
      ticket++;
      activeJob.cancel();
      activeJob = null;
    }
    highlightComplete = false;
    clearTokens();
    scheduleHighlight();
  },
);
watch([() => props.path, language, isDark, () => props.fullTexts, () => props.boldWords], () => {
  cancelHighlight();
  clearTokens();
  highlight();
});

onMounted(highlight);
onDeactivated(() => {
  unbindCopyContainer();
  if (!highlightComplete) cancelHighlight();
});
onActivated(() => {
  syncCopyContainer();
  if (!highlightComplete && activeJob === null && throttleTimer === null) highlight();
});
onBeforeUnmount(() => {
  cancelHighlight();
});

const gutterCh = computed(() => {
  let maxNo = 0;
  if (Array.isArray(props.lineNumbers)) {
    for (const n of props.lineNumbers) if (n > maxNo) maxNo = n;
  } else {
    for (const l of props.lines ?? []) {
      if (l.oldNo !== undefined && l.oldNo > maxNo) maxNo = l.oldNo;
      if (l.newNo !== undefined && l.newNo > maxNo) maxNo = l.newNo;
    }
  }
  if (props.expectedMaxLine !== undefined && props.expectedMaxLine > maxNo) maxNo = props.expectedMaxLine;
  return Math.max(1, String(maxNo).length);
});

const oldTokenRow = computed(() => {
  const map = new Map<number, number>();
  let i = 0;
  for (const l of props.lines ?? []) {
    if (l.oldNo !== undefined) map.set(l.oldNo, i++);
  }
  return map;
});
const newTokenRow = computed(() => {
  const map = new Map<number, number>();
  let i = 0;
  for (const l of props.lines ?? []) {
    if (l.newNo !== undefined) map.set(l.newNo, i++);
  }
  return map;
});

function plainTokensAt(index: number): readonly HighlightToken[] | null {
  void tokenVersion.value;
  return plainTokenRows[index] ?? null;
}

function rowTokens(line: DiffViewLine): readonly HighlightToken[] | null {
  void tokenVersion.value;
  if (line.type === 'del') {
    if (line.oldNo === undefined) return null;
    const row = props.fullTexts ? line.oldNo - 1 : oldTokenRow.value.get(line.oldNo);
    return row === undefined ? null : (beforeTokenRows[row] ?? null);
  }
  if (line.newNo === undefined) return null;
  const row = props.fullTexts ? line.newNo - 1 : newTokenRow.value.get(line.newNo);
  return row === undefined ? null : (afterTokenRows[row] ?? null);
}

const styleCache = new Map<string, Readonly<Record<string, string>>>();
function tokenStyle(token: HighlightToken): Readonly<Record<string, string>> | null {
  const color = token.color ?? '';
  const fontStyle = token.fontStyle ?? 0;
  const isBold = Boolean((fontStyle & 2) || props.boldWords?.includes(token.content.trim()));
  if (color === '' && fontStyle === 0 && !isBold) return null;
  const key = `${color}|${fontStyle}|${isBold ? 1 : 0}`;
  const cached = styleCache.get(key);
  if (cached !== undefined) return cached;
  const style: Record<string, string> = {};
  if (color !== '') style.color = color;
  if (fontStyle & 1) style.fontStyle = 'italic';
  if (isBold) style.fontWeight = 'var(--weight-semibold)';
  if (fontStyle & 4) style.textDecoration = 'underline';
  Object.freeze(style);
  styleCache.set(key, style);
  return style;
}

// Virtualization
const rootRef = ref<HTMLElement | null>(null);
const viewport = shallowRef<HysteresisViewport | null>(null);
const hasLaidOutViewport = shallowRef(false);
const hiddenVirtualized = shallowRef(false);
const rowHeight = shallowRef(HL_DEFAULT_ROW_HEIGHT);
const charsPerLine = shallowRef(80);
const measuredWrapHeights = new Map<number, number>();
const wrapVersion = shallowRef(0);
const fontScale = useFontScale();
let lastWrapWidth = 0;
let fixedRowHeightMeasured = false;
let scroller: HTMLElement | null = null;
let copyContainer: HTMLElement | null = null;
let resizeObserver: ResizeObserver | null = null;
let unregisterSelectionExtractor: (() => void) | null = null;

function findScrollContainer(root: HTMLElement): HTMLElement | null {
  if (props.framed) return root;
  let fallback: HTMLElement | null = null;
  let el = root.parentElement;
  while (el && el !== document.body && el !== document.documentElement) {
    const style = getComputedStyle(el);
    const overflowY = style.overflowY;
    if (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') {
      if (fallback === null) fallback = el;
      const flexConstrained = style.minHeight === '0px' && style.flexGrow !== '' && style.flexGrow !== '0';
      const maxConstrained = style.maxHeight !== '' && style.maxHeight !== 'none';
      if (
        overflowY === 'scroll' ||
        el.scrollHeight > el.clientHeight + 1 ||
        maxConstrained ||
        flexConstrained ||
        el.hasAttribute('data-panel-content')
      ) {
        return el;
      }
    }
    el = el.parentElement;
  }
  return fallback ?? root.parentElement;
}

function findCopyContainer(root: HTMLElement): HTMLElement | null {
  const panelContent = root.closest<HTMLElement>('[data-panel-content]');
  if (panelContent && panelContent !== root) return panelContent;
  if (scroller && scroller !== root) return scroller;
  return null;
}

function onContainerCopy(event: ClipboardEvent): void {
  if (event.defaultPrevented || !virtualEnabled.value || isEditableTarget(event.target)) return;
  const root = rootRef.value;
  if (!root) return;
  if (event.target instanceof Node && root.contains(event.target)) return;
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
  if (!sel.getRangeAt(0).intersectsNode(root)) return;
  onCopy(event);
}

function unbindCopyContainer(): void {
  copyContainer?.removeEventListener('copy', onContainerCopy);
  copyContainer = null;
}

function syncCopyContainer(): void {
  const root = rootRef.value;
  const next = root && virtualEnabled.value ? findCopyContainer(root) : null;
  if (next === copyContainer) return;
  unbindCopyContainer();
  if (next) {
    next.addEventListener('copy', onContainerCopy);
    copyContainer = next;
  }
}

function estimatedTotalHeight(): number {
  const offsets = wrapOffsets.value;
  if (offsets) return offsets[totalRows.value] ?? 0;
  return totalRows.value * rowHeight.value;
}

function measureViewport(force = false): void {
  if (!props.virtualize || totalRows.value <= HL_VIRTUALIZE_MIN_ROWS) {
    if (viewport.value !== null) viewport.value = null;
    hiddenVirtualized.value = false;
    return;
  }
  const root = rootRef.value;
  if (!root || !scroller) return;
  const height = scroller.clientHeight;
  if (height <= 0) {
    if (hasLaidOutViewport.value) return;
    if (hasDisplayNoneAncestor(scroller)) {
      hiddenVirtualized.value = true;
      if (viewport.value !== null) viewport.value = null;
    }
    return;
  }
  hasLaidOutViewport.value = true;
  hiddenVirtualized.value = false;
  const top = scroller === root
    ? root.scrollTop
    : scroller.getBoundingClientRect().top - root.getBoundingClientRect().top;
  const next = computeHysteresisViewport(
    viewport.value,
    top,
    height,
    estimatedTotalHeight(),
    HL_OVERSCAN_PX,
    HL_REFILL_MARGIN_PX,
    force,
  );
  if (next !== viewport.value) viewport.value = next;
}

function onScrollerScroll(): void {
  measureViewport(false);
}

function unbindScroller(): void {
  unbindCopyContainer();
  scroller?.removeEventListener('scroll', onScrollerScroll);
  resizeObserver?.disconnect();
  resizeObserver = null;
  scroller = null;
}

function bindScroller(): void {
  unbindScroller();
  const root = rootRef.value;
  if (!root) return;
  scroller = findScrollContainer(root);
  if (!scroller) return;
  scroller.addEventListener('scroll', onScrollerScroll, { passive: true });
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => {
      measureViewport(false);
      if (props.wrap || !fixedRowHeightMeasured) measureMountedRows();
    });
    resizeObserver.observe(scroller);
    if (scroller !== root) resizeObserver.observe(root);
  }
  measureViewport(true);
  syncCopyContainer();
}

onMounted(() => {
  if (!scroller) bindScroller();
  if (rootRef.value) {
    unregisterSelectionExtractor = registerSelectionTextExtractor(rootRef.value, (range) => {
      if (!virtualEnabled.value) return null;
      return extractSelectionFromRange(range)?.plain ?? null;
    });
  }
  void document.fonts?.ready.then(() => {
    fixedRowHeightMeasured = false;
    lastWrapWidth = 0;
    measuredWrapHeights.clear();
    wrapVersion.value++;
    measureMountedRows();
  });
});
watch(() => [props.framed, props.virtualize] as const, () => void nextTick(bindScroller));
onBeforeUnmount(() => {
  unregisterSelectionExtractor?.();
  unregisterSelectionExtractor = null;
  unbindScroller();
});

const virtualEnabled = computed(
  () => props.virtualize && totalRows.value > HL_VIRTUALIZE_MIN_ROWS && ((viewport.value?.height ?? 0) > 0 || hiddenVirtualized.value),
);

watch(virtualEnabled, syncCopyContainer);

const selectionSpan = useSelectionPinning(rootRef, virtualEnabled);

function rawRowText(index: number): string {
  return isDiff.value ? (props.lines?.[index]?.text ?? '') : (plainRows.value[index] ?? '');
}

const wrapOffsets = computed<number[] | null>(() => {
  if (!virtualEnabled.value || !props.wrap) return null;
  void wrapVersion.value;
  const count = totalRows.value;
  const base = rowHeight.value;
  const cpl = Math.max(16, charsPerLine.value);
  const offsets: number[] = [0];
  for (let i = 0; i < count; i++) {
    const known = measuredWrapHeights.get(i);
    const h = known !== undefined ? known : Math.max(1, Math.ceil(rawRowText(i).length / cpl)) * base;
    offsets.push(offsets[i]! + h);
  }
  return offsets;
});

const pinnedRowIndex = computed<number | null>(() => {
  if (isDiff.value || props.targetLine === undefined) return null;
  const gutter = plainGutter.value;
  if (gutter) {
    const idx = gutter.indexOf(props.targetLine);
    return idx >= 0 ? idx : null;
  }
  const idx = props.targetLine - 1;
  return idx >= 0 && idx < plainRows.value.length ? idx : null;
});

const rootStyle = computed<Readonly<Record<string, string>>>(() => ({ '--gutter-ch': `${gutterCh.value}ch` }));

const displayWindow = computed<VirtualWindowResult>(() => {
  const count = totalRows.value;
  if (!virtualEnabled.value) return buildFullWindow(count, rowHeight.value);
  const pinned = new Set<number>();
  if (pinnedRowIndex.value !== null) pinned.add(pinnedRowIndex.value);
  addPinnedSelectionRows(pinned, selectionSpan.value, count);
  return buildVirtualWindow(count, rowHeight.value, wrapOffsets.value, viewport.value, pinned);
});

const maxLineChars = computed(() => {
  if (!virtualEnabled.value || props.wrap) return 0;
  let max = 0;
  if (isDiff.value) {
    for (const line of props.lines ?? []) if (line.text.length > max) max = line.text.length;
  } else {
    for (const row of plainRows.value) if (row.length > max) max = row.length;
  }
  return max;
});

const hwidthStyle = computed(() =>
  maxLineChars.value > 0
    ? { width: `calc(${maxLineChars.value}ch + var(--gutter-ch, 1ch) + 40px)` }
    : undefined,
);

function measureMountedRows(): void {
  const root = rootRef.value;
  if (!root || !virtualEnabled.value) return;
  if (!props.wrap) {
    if (fixedRowHeightMeasured) return;
    const first = root.querySelector<HTMLElement>('.hl-row');
    const h = first?.getBoundingClientRect().height ?? 0;
    if (h > 0) {
      fixedRowHeightMeasured = true;
      if (Math.abs(h - rowHeight.value) > 0.5) {
        rowHeight.value = h;
      }
    }
    return;
  }
  const { lineHeight, charWidth } = measureFontMetrics(root);
  const width = root.clientWidth;
  if (width > 0 && Math.abs(width - lastWrapWidth) > 4) {
    lastWrapWidth = width;
    measuredWrapHeights.clear();
    charsPerLine.value = Math.max(16, Math.floor(Math.max(120, width - 80) / charWidth));
    wrapVersion.value++;
  }
  let changed = false;
  let minRowHeight = Number.POSITIVE_INFINITY;
  for (const row of root.querySelectorAll<HTMLElement>('.hl-row[data-row-index]')) {
    const idx = Number(row.dataset.rowIndex);
    const h = row.getBoundingClientRect().height;
    if (!Number.isFinite(idx) || h <= 0) continue;
    if (h < minRowHeight) minRowHeight = h;
    const prev = measuredWrapHeights.get(idx);
    if (prev === undefined || Math.abs(prev - h) > 0.5) {
      measuredWrapHeights.set(idx, h);
      changed = true;
    }
  }
  if (!fixedRowHeightMeasured) {
    fixedRowHeightMeasured = syncBaseRowHeight(rowHeight, lineHeight, minRowHeight);
  }
  if (changed) wrapVersion.value++;
}

watch(fontScale, () => {
  fixedRowHeightMeasured = false;
  lastWrapWidth = 0;
  measuredWrapHeights.clear();
  wrapVersion.value++;
  void nextTick(() => {
    measureMountedRows();
    measureViewport(true);
  });
});

watch(
  () => [props.code, props.lines, props.wrap] as const,
  (_next, prev) => {
    if (prev === undefined || prev[2] !== props.wrap) {
      fixedRowHeightMeasured = false;
      lastWrapWidth = 0;
    }
    measuredWrapHeights.clear();
    wrapVersion.value++;
    void nextTick(() => {
      measureViewport(true);
      if (props.wrap || !fixedRowHeightMeasured) measureMountedRows();
    });
  },
);

watch(
  () => [displayWindow.value.entries.length, displayWindow.value.entries[0]?.index ?? -1] as const,
  () => {
    if (virtualEnabled.value && (props.wrap || !fixedRowHeightMeasured)) measureMountedRows();
  },
  { flush: 'post' },
);

function alignTargetRow(clamped: number, align: 'center' | 'start'): boolean {
  const root = rootRef.value;
  if (!root || !scroller) return false;
  const target = root.querySelector<HTMLElement>(`.hl-row[data-row-index="${clamped}"]`);
  if (!target) return false;
  const bodyRect = scroller.getBoundingClientRect();
  const elRect = target.getBoundingClientRect();
  const relTop = elRect.top - bodyRect.top + scroller.scrollTop;
  scroller.scrollTop = Math.max(
    0,
    align === 'center' ? relTop - scroller.clientHeight / 2 + elRect.height / 2 : relTop,
  );
  return true;
}

function computeEstimatedScrollTop(clamped: number, align: 'center' | 'start'): number {
  const root = rootRef.value!;
  const container = scroller!;
  const offsets = wrapOffsets.value;
  const estTop = offsets ? offsets[clamped]! : clamped * rowHeight.value;
  const estHeight = offsets ? (offsets[clamped + 1]! - offsets[clamped]!) : rowHeight.value;
  const rootOffset = container === root
    ? 0
    : root.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
  const desired = align === 'center'
    ? rootOffset + estTop - container.clientHeight / 2 + estHeight / 2
    : rootOffset + estTop;
  return Math.max(0, desired);
}

function scrollToRow(index: number, align: 'center' | 'start' = 'center'): void {
  const root = rootRef.value;
  if (!root || totalRows.value === 0) return;
  if (!scroller) bindScroller();
  if (!scroller) return;
  const clamped = Math.max(0, Math.min(totalRows.value - 1, index));
  if (!virtualEnabled.value) {
    alignTargetRow(clamped, align);
    return;
  }
  measureMountedRows();
  scroller.scrollTop = computeEstimatedScrollTop(clamped, align);
  measureViewport(true);
  void nextTick(() => {
    measureMountedRows();
    if (!alignTargetRow(clamped, align) && scroller) {
      scroller.scrollTop = computeEstimatedScrollTop(clamped, align);
      measureViewport(true);
      void nextTick(() => {
        measureMountedRows();
        alignTargetRow(clamped, align);
        measureViewport(true);
      });
      return;
    }
    measureViewport(true);
  });
}

function scrollToLine(lineNo: number, align: 'center' | 'start' = 'center'): void {
  if (isDiff.value) return;
  const gutter = plainGutter.value;
  const index = gutter ? gutter.indexOf(lineNo) : lineNo - 1;
  if (index < 0 || index >= plainRows.value.length) return;
  scrollToRow(index, align);
}

defineExpose({ scrollToRow, scrollToLine });

function comparePoints(aNode: Node, aOffset: number, bNode: Node, bOffset: number): -1 | 0 | 1 {
  if (aNode === bNode) return aOffset < bOffset ? -1 : aOffset > bOffset ? 1 : 0;
  const pos = aNode.compareDocumentPosition(bNode);
  if (pos & Node.DOCUMENT_POSITION_CONTAINS) {
    let child: Node = aNode;
    while (child.parentNode !== bNode) child = child.parentNode!;
    let index = 0;
    for (let n = bNode.firstChild; n && n !== child; n = n.nextSibling) index++;
    return index < bOffset ? -1 : 1;
  }
  if (pos & Node.DOCUMENT_POSITION_CONTAINED_BY) {
    let child: Node = bNode;
    while (child.parentNode !== aNode) child = child.parentNode!;
    let index = 0;
    for (let n = aNode.firstChild; n && n !== child; n = n.nextSibling) index++;
    return aOffset <= index ? -1 : 1;
  }
  if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
  if (pos & Node.DOCUMENT_POSITION_PRECEDING) return 1;
  return 0;
}

const lineEols = computed<string[] | null>(() => {
  if (typeof props.code !== 'string') return null;
  const segments = props.code.split(/(\r\n|\n)/);
  const eols: string[] = [];
  for (let i = 1; i < segments.length; i += 2) eols.push(segments[i]!);
  if (props.code !== '' && !props.code.endsWith('\n')) eols.push('');
  return eols;
});

function fullSourceText(): string {
  if (isDiff.value) return (props.lines ?? []).map((line) => line.text).join('\n');
  if (typeof props.code === 'string') return props.code;
  return plainRows.value.join('\n');
}

function extractSelectionFromRange(range: Range): { plain: string; selected: Range; hasVirtualGap: boolean } | null {
  const root = rootRef.value;
  if (!root) return null;
  const doc = root.ownerDocument;
  const full = doc.createRange();
  full.selectNodeContents(root);
  const before = doc.createRange();
  if (comparePoints(range.startContainer, range.startOffset, full.startContainer, full.startOffset) < 0) {
    before.setStart(range.startContainer, range.startOffset);
    before.setEnd(full.startContainer, full.startOffset);
  }
  const after = doc.createRange();
  if (comparePoints(range.endContainer, range.endOffset, full.endContainer, full.endOffset) > 0) {
    after.setStart(full.endContainer, full.endOffset);
    after.setEnd(range.endContainer, range.endOffset);
  }
  if (before.toString().trim().length > 0 || after.toString().trim().length > 0) return null;

  const selected = range.cloneRange();
  if (comparePoints(selected.startContainer, selected.startOffset, full.startContainer, full.startOffset) < 0) selected.setStart(full.startContainer, full.startOffset);
  if (comparePoints(selected.endContainer, selected.endOffset, full.endContainer, full.endOffset) > 0) selected.setEnd(full.endContainer, full.endOffset);

  if (
    virtualEnabled.value &&
    comparePoints(selected.startContainer, selected.startOffset, full.startContainer, full.startOffset) <= 0 &&
    comparePoints(selected.endContainer, selected.endOffset, full.endContainer, full.endOffset) >= 0
  ) {
    return { plain: fullSourceText(), selected, hasVirtualGap: true };
  }

  const matched = new Map<number, string>();
  let firstIdx = Number.POSITIVE_INFINITY;
  let lastIdx = -1;
  const eols = lineEols.value;
  let startClamped = false;
  let endClamped = false;
  let fallbackIndex = -1;
  for (const row of root.querySelectorAll<HTMLElement>('.hl-row')) {
    fallbackIndex++;
    const rawIdx = row.dataset.rowIndex;
    const rowIndex = rawIdx !== undefined ? Number(rawIdx) : fallbackIndex;
    const textEl = row.querySelector('.hl-text');
    if (!textEl) continue;
    if (comparePoints(selected.endContainer, selected.endOffset, textEl, 0) <= 0) {
      if (matched.size > 0) break;
      continue;
    }
    if (comparePoints(selected.startContainer, selected.startOffset, textEl, textEl.childNodes.length) > 0) continue;
    const rowRange = doc.createRange();
    rowRange.selectNodeContents(textEl);
    if (comparePoints(selected.startContainer, selected.startOffset, rowRange.startContainer, rowRange.startOffset) > 0) {
      rowRange.setStart(selected.startContainer, selected.startOffset);
      startClamped = true;
    }
    if (comparePoints(selected.endContainer, selected.endOffset, rowRange.endContainer, rowRange.endOffset) < 0) {
      rowRange.setEnd(selected.endContainer, selected.endOffset);
      endClamped = true;
    }
    const eol = eols?.[rowIndex] ?? '';
    const text = eol === '\r\n' ? rowRange.toString().replace(/\r$/, '') : rowRange.toString();
    matched.set(rowIndex, text);
    if (rowIndex < firstIdx) firstIdx = rowIndex;
    if (rowIndex > lastIdx) lastIdx = rowIndex;
  }
  if (matched.size === 0) return null;

  const hasVirtualGap = lastIdx - firstIdx + 1 > matched.size;
  const parts: string[] = [];
  const partEols: string[] = [];
  for (let idx = firstIdx; idx <= lastIdx; idx++) {
    const eol = eols?.[idx] ?? '';
    const text = matched.get(idx) ?? (eol === '\r\n' ? rawRowText(idx).replace(/\r$/, '') : rawRowText(idx));
    parts.push(text);
    partEols.push(eol);
  }

  let plain = parts.join('\n');
  if (eols !== null) {
    const coversAll = parts.length === totalRows.value && !startClamped && !endClamped;
    plain = '';
    for (let k = 0; k < parts.length; k++) {
      plain += parts[k];
      if (k < parts.length - 1 || coversAll) plain += partEols[k];
    }
  }

  return { plain, selected, hasVirtualGap };
}

function onCopy(event: ClipboardEvent): void {
  const sel = window.getSelection();
  const root = rootRef.value;
  const clip = event.clipboardData;
  if (!sel || sel.isCollapsed || sel.rangeCount === 0 || !root || !clip) return;
  const extracted = extractSelectionFromRange(sel.getRangeAt(0));
  if (!extracted) return;

  clip.setData('text/plain', extracted.plain);
  if (!extracted.hasVirtualGap) {
    const doc = root.ownerDocument;
    const fragment = extracted.selected.cloneContents();
    for (const el of fragment.querySelectorAll('.hl-gutter, .hl-sign, .hl-vspace, .hl-hwidth')) el.remove();
    for (const textEl of fragment.querySelectorAll('.hl-text')) {
      if (textEl.textContent === '') textEl.appendChild(doc.createElement('br'));
    }
    const htmlHost = doc.createElement('div');
    htmlHost.appendChild(fragment);
    clip.setData('text/html', htmlHost.innerHTML);
  }
  event.preventDefault();
}

function sign(line: DiffViewLine): string {
  return line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' ';
}
</script>

<template>
  <div ref="rootRef" class="hl-code" :class="{ gutter: showDiffGutter, 'plain-pad': !isDiff && !plainGutter, framed, wrap }" :style="rootStyle" :data-virtual-selection="virtualEnabled ? '' : undefined" @copy="onCopy">
    <div class="hl-body">
      <div
        v-if="hwidthStyle"
        class="hl-hwidth"
        aria-hidden="true"
        :style="hwidthStyle"
      />
      <div v-if="displayWindow.spaceBefore > 0" class="hl-vspace" aria-hidden="true" :style="displayWindow.spaceBeforeStyle" />
      <template v-if="isDiff">
        <div v-for="entry in displayWindow.entries" :key="entry.index" class="hl-row" :class="`row-${lines![entry.index]!.type}`" :data-row-index="entry.index" :style="entry.gapBefore > 0 ? { marginTop: `${entry.gapBefore}px` } : undefined">
          <template v-if="showDiffGutter">
            <span v-if="showOldGutter" class="hl-gutter">{{ lines![entry.index]!.oldNo ?? '' }}</span>
            <span v-if="showNewGutter" class="hl-gutter new">{{ lines![entry.index]!.newNo ?? '' }}</span>
          </template>
          <span class="hl-sign">{{ sign(lines![entry.index]!) }}</span>
          <span class="hl-text"><template v-if="rowTokens(lines![entry.index]!)"><template v-for="(t, j) in rowTokens(lines![entry.index]!) ?? []" :key="j"><span v-if="tokenStyle(t)" :style="tokenStyle(t)!">{{ t.content }}</span><template v-else>{{ t.content }}</template></template></template><template v-else>{{ lines![entry.index]!.text }}</template></span>
        </div>
      </template>
      <template v-else>
        <div v-for="entry in displayWindow.entries" :key="entry.index" class="hl-row" :class="lineClass?.(plainGutter?.[entry.index] ?? -1)" :data-line="plainGutter?.[entry.index]" :data-row-index="entry.index" :style="entry.gapBefore > 0 ? { marginTop: `${entry.gapBefore}px` } : undefined">
          <span v-if="plainGutter" class="hl-gutter">{{ plainGutter[entry.index] ?? '' }}</span>
          <span class="hl-text"><template v-if="plainTokensAt(entry.index)"><template v-for="(t, j) in plainTokensAt(entry.index) ?? []" :key="j"><span v-if="tokenStyle(t)" :style="tokenStyle(t)!">{{ t.content }}</span><template v-else>{{ t.content }}</template></template></template><template v-else>{{ plainRows[entry.index] }}</template></span>
        </div>
      </template>
      <div v-if="displayWindow.spaceAfter > 0" class="hl-vspace" aria-hidden="true" :style="displayWindow.spaceAfterStyle" />
    </div>
  </div>
</template>

<style scoped>
.hl-code {
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-md);
  background: var(--color-well);
  overflow: auto;
  max-height: calc(24 * 1.5 * var(--text-base));
  overscroll-behavior-y: auto;
  overscroll-behavior-x: contain;
  font-family: var(--font-mono);
  font-size: var(--code-font-size);
  line-height: var(--leading-normal);
  font-feature-settings: "liga" 0, "calt" 0;
  font-variant-ligatures: none;
}
.hl-code:not(.framed) {
  border: none;
  border-radius: 0;
  background: transparent;
  max-height: none;
  overflow: visible;
}
.hl-body {
  width: max-content;
  min-width: 100%;
  padding: var(--space-1) 0 var(--space-2);
}
.hl-vspace {
  pointer-events: none;
  overflow-anchor: none;
}
.hl-hwidth {
  height: 0;
  pointer-events: none;
  overflow-anchor: none;
}
.hl-code.plain-pad .hl-body {
  padding-left: var(--space-3);
}
.hl-row {
  display: flex;
  align-items: flex-start;
  min-height: calc(1em * var(--leading-normal));
  white-space: pre;
  width: 100%;
}
.hl-gutter {
  flex: none;
  box-sizing: content-box;
  min-width: var(--gutter-ch, 1ch);
  padding: 0 var(--space-2);
  text-align: right;
  color: var(--color-text-faint);
  user-select: none;
  border-right: var(--p-hairline) solid var(--color-line);
  font-variant-numeric: tabular-nums;
}
.hl-sign {
  flex: none;
  width: 16px;
  text-align: center;
  color: var(--color-text-muted);
  user-select: none;
}
.hl-text {
  flex: none;
  padding-right: 14px;
  white-space: pre;
  color: var(--color-text);
  contain: style;
}
.hl-gutter + .hl-text {
  padding-left: var(--space-2);
}
.hl-code.wrap .hl-body {
  width: 100%;
}
.hl-code.wrap .hl-text {
  flex: 1 1 auto;
  min-width: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.row-add {
  background: var(--color-diff-add-bg);
}
.row-add .hl-sign {
  color: var(--color-diff-add-fg);
}
.row-del {
  background: var(--color-diff-del-bg);
}
.row-del .hl-sign {
  color: var(--color-diff-del-fg);
}
.row-hunk {
  background: var(--color-surface-sunken);
}
.row-hunk .hl-text {
  color: var(--color-text-muted);
}
.hl-code.gutter .row-add {
  box-shadow: inset 2px 0 0 color-mix(in srgb, var(--color-diff-add-fg) 55%, transparent);
}
.hl-code.gutter .row-del {
  box-shadow: inset 2px 0 0 color-mix(in srgb, var(--color-diff-del-fg) 55%, transparent);
}
</style>
