import { onBeforeUnmount, ref, shallowRef, watch, type Ref, type ShallowRef } from 'vue';

export interface VirtualSlice {
  readonly startY: number;
  readonly endY: number;
}

export interface VirtualWindowEntry {
  readonly index: number;
  readonly gapBefore: number;
}

export interface VirtualWindowResult {
  readonly spaceBefore: number;
  readonly spaceBeforeStyle: Readonly<{ height: string }> | undefined;
  readonly entries: readonly VirtualWindowEntry[];
  readonly spaceAfter: number;
  readonly spaceAfterStyle: Readonly<{ height: string }> | undefined;
  readonly totalHeight: number;
}

export interface HysteresisViewport {
  readonly startY: number;
  readonly endY: number;
  readonly height: number;
}

export const MAX_CONTIGUOUS_SELECTION_PIN_ROWS = 400;

export function findOffsetIndex(offsets: readonly number[], y: number): number {
  let lo = 0;
  let hi = offsets.length - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if (offsets[mid]! <= y) lo = mid;
    else hi = mid - 1;
  }
  return Math.max(0, lo);
}

export function buildVirtualWindow(
  count: number,
  fixedRowHeight: number,
  offsets: readonly number[] | null,
  slice: VirtualSlice | null | undefined,
  pinnedIndices?: ReadonlySet<number>,
): VirtualWindowResult {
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
  const totalHeight = offsets ? offsets[count]! : count * fixedRowHeight;
  const offsetOf = (idx: number): number => (offsets ? offsets[idx]! : idx * fixedRowHeight);

  const chosen = new Set<number>();
  if (pinnedIndices) {
    for (const idx of pinnedIndices) {
      if (idx >= 0 && idx < count) chosen.add(idx);
    }
  }
  if (slice !== null && slice !== undefined && slice.endY > slice.startY) {
    const first = offsets
      ? findOffsetIndex(offsets, slice.startY)
      : Math.max(0, Math.floor(slice.startY / fixedRowHeight));
    const last = offsets
      ? Math.min(count - 1, findOffsetIndex(offsets, slice.endY) + 1)
      : Math.min(count - 1, Math.ceil(slice.endY / fixedRowHeight));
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

  const sorted = [...chosen].toSorted((a, b) => a - b);
  const entries: VirtualWindowEntry[] = [];
  let spaceBefore = 0;
  let prevEnd = 0;
  for (let i = 0; i < sorted.length; i++) {
    const index = sorted[i]!;
    const start = offsetOf(index);
    const gap = Math.max(0, start - prevEnd);
    if (i === 0) {
      spaceBefore = gap;
      entries.push({ index, gapBefore: 0 });
    } else {
      entries.push({ index, gapBefore: gap });
    }
    prevEnd = offsetOf(index + 1);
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

export function buildFullWindow(count: number, fixedRowHeight: number): VirtualWindowResult {
  const entries = Array.from({ length: count }, (_, index): VirtualWindowEntry => ({ index, gapBefore: 0 }));
  return {
    spaceBefore: 0,
    spaceBeforeStyle: undefined,
    entries,
    spaceAfter: 0,
    spaceAfterStyle: undefined,
    totalHeight: count * fixedRowHeight,
  };
}

export function computeHysteresisViewport(
  prev: HysteresisViewport | null,
  top: number,
  height: number,
  maxEnd: number,
  overscan: number,
  refillMargin: number,
  force = false,
): HysteresisViewport {
  if (!force && prev !== null && prev.height === height && maxEnd > 0) {
    const needTop = Math.max(0, Math.min(maxEnd, top - refillMargin));
    const needBottom = Math.max(0, Math.min(maxEnd, top + height + refillMargin));
    if (prev.startY <= needTop && prev.endY >= needBottom) return prev;
  }
  const startY = Math.max(0, Math.floor(top - overscan));
  const endY = maxEnd > 0
    ? Math.min(maxEnd, Math.ceil(top + height + overscan))
    : Math.ceil(top + height + overscan);
  if (prev !== null && prev.startY === startY && prev.endY === endY && prev.height === height) return prev;
  return { startY, endY, height };
}

export function hasDisplayNoneAncestor(el: HTMLElement | null): boolean {
  if (!el || typeof getComputedStyle !== 'function') return false;
  let cur: HTMLElement | null = el;
  while (cur) {
    if (getComputedStyle(cur).display === 'none') return true;
    cur = cur.parentElement;
  }
  return false;
}

const fontScaleRef = ref<string>('medium');
let fontScaleStarted = false;

function readFontScale(): string {
  const root = document.documentElement;
  const scale = root.dataset['fontScale'] ?? 'medium';
  const style = root.style;
  return [
    scale,
    style.getPropertyValue('--user-font-mono').trim(),
    style.getPropertyValue('--user-code-size').trim(),
    style.getPropertyValue('--user-font-ui').trim(),
    style.getPropertyValue('--base-font').trim(),
  ].join('|');
}

export function measureFontMetrics(el: HTMLElement): { lineHeight: number; charWidth: number } {
  if (typeof getComputedStyle !== 'function') return { lineHeight: 0, charWidth: 7.5 };
  const style = getComputedStyle(el);
  const parsedLine = Number.parseFloat(style.lineHeight);
  const parsedFont = Number.parseFloat(style.fontSize);
  const charWidth = Number.isFinite(parsedFont) && parsedFont > 0 ? Math.max(4, parsedFont * 0.6) : 7.5;
  const lineHeight = Number.isFinite(parsedLine) && parsedLine > 0 ? parsedLine : 0;
  return { lineHeight, charWidth };
}

export function syncBaseRowHeight(
  rowHeight: ShallowRef<number>,
  measured: number,
  fallbackMin: number,
): boolean {
  const base = measured > 0 ? measured : Number.isFinite(fallbackMin) ? fallbackMin : 0;
  if (base <= 0) return false;
  if (Math.abs(base - rowHeight.value) > 0.5) rowHeight.value = base;
  return true;
}

export function useFontScale(): Readonly<Ref<string>> {
  if (!fontScaleStarted && typeof window !== 'undefined' && typeof document !== 'undefined') {
    fontScaleStarted = true;
    fontScaleRef.value = readFontScale();
    if (typeof MutationObserver !== 'undefined') {
      new MutationObserver(() => {
        const next = readFontScale();
        if (next !== fontScaleRef.value) fontScaleRef.value = next;
      }).observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-font-scale', 'style'],
      });
    }
  }
  return fontScaleRef;
}

export interface SelectionRowSpan {
  readonly start: number;
  readonly end: number;
}

function rowIndexOfNode(node: Node | null, root: HTMLElement): number | null {
  if (!node || !root.contains(node)) return null;
  const el = node instanceof Element ? node : node.parentElement;
  const row = el?.closest<HTMLElement>('[data-row-index]');
  if (!row || !root.contains(row)) return null;
  const idx = Number(row.dataset['rowIndex']);
  return Number.isFinite(idx) ? idx : null;
}

export function useSelectionPinning(
  rootRef: Ref<HTMLElement | null | undefined>,
  enabled: Readonly<Ref<boolean>>,
): ShallowRef<SelectionRowSpan | null> {
  const span = shallowRef<SelectionRowSpan | null>(null);
  let listening = false;

  function syncSelection(): void {
    const root = rootRef.value;
    if (!root || !enabled.value || typeof window === 'undefined') {
      if (span.value !== null) span.value = null;
      return;
    }
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) {
      if (span.value !== null) span.value = null;
      return;
    }
    const anchorIdx = rowIndexOfNode(sel.anchorNode, root);
    const focusIdx = rowIndexOfNode(sel.focusNode, root);
    if (anchorIdx === null && focusIdx === null) {
      const range = sel.getRangeAt(0);
      const startIdx = rowIndexOfNode(range.startContainer, root);
      const endIdx = rowIndexOfNode(range.endContainer, root);
      if (startIdx === null && endIdx === null) {
        if (span.value !== null) span.value = null;
        return;
      }
      const lo = Math.min(startIdx ?? endIdx!, endIdx ?? startIdx!);
      const hi = Math.max(startIdx ?? endIdx!, endIdx ?? startIdx!);
      if (span.value?.start !== lo || span.value?.end !== hi) span.value = { start: lo, end: hi };
      return;
    }
    const lo = Math.min(anchorIdx ?? focusIdx!, focusIdx ?? anchorIdx!);
    const hi = Math.max(anchorIdx ?? focusIdx!, focusIdx ?? anchorIdx!);
    if (span.value?.start !== lo || span.value?.end !== hi) span.value = { start: lo, end: hi };
  }

  function setListening(active: boolean): void {
    if (typeof document === 'undefined' || active === listening) return;
    listening = active;
    if (active) document.addEventListener('selectionchange', syncSelection);
    else document.removeEventListener('selectionchange', syncSelection);
  }

  watch(
    enabled,
    (active) => {
      setListening(active);
      if (!active && span.value !== null) span.value = null;
    },
    { immediate: true },
  );

  onBeforeUnmount(() => setListening(false));
  return span;
}

export function addPinnedSelectionRows(pinned: Set<number>, span: SelectionRowSpan | null, count: number): void {
  if (!span || count === 0) return;
  const lo = Math.max(0, Math.min(count - 1, span.start));
  const hi = Math.max(0, Math.min(count - 1, span.end));
  if (hi - lo <= MAX_CONTIGUOUS_SELECTION_PIN_ROWS) {
    for (let i = lo; i <= hi; i++) pinned.add(i);
  } else {
    pinned.add(lo);
    pinned.add(hi);
  }
}
