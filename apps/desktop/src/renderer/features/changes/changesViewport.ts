import type { InjectionKey, Ref } from 'vue';
import {
  buildSplitRows,
  buildUnifiedRows,
  type ChangeHunk,
  type DiffLayout,
  type SplitDiffRow,
  type UnifiedDiffRow,
} from './diffModel';

export const CHANGES_VIRTUALIZE_MIN_ROWS = 150;
export const CHANGES_OVERSCAN_PX = 800;
export const CHANGES_REFILL_MARGIN_PX = 360;
export const CHANGES_DEFAULT_ROW_HEIGHT = 20;
export const CHANGES_HUNK_HEADER_HEIGHT = 28;
export const CHANGES_CARD_CHROME_HEIGHT = 52;

export interface CardViewportSlice {
  readonly startY: number;
  readonly endY: number;
}

export interface ChangesViewportContext {
  readonly enabled: Readonly<Ref<boolean>>;
  readonly panelActive: Readonly<Ref<boolean>>;
  readonly sliceFor: (path: string) => CardViewportSlice | null;
  readonly requestMeasure: () => void;
}

export const ChangesViewportKey: InjectionKey<ChangesViewportContext> = Symbol('ChangesViewport');

export function nextCardSlice(
  prev: CardViewportSlice | null,
  topInView: number,
  bottomInView: number,
  bodyTopInView: number,
  bodyHeight: number,
  viewportHeight: number,
): CardViewportSlice | null {
  if (bottomInView < -CHANGES_OVERSCAN_PX || topInView > viewportHeight + CHANGES_OVERSCAN_PX) {
    return null;
  }
  if (prev === null && (bottomInView < -CHANGES_REFILL_MARGIN_PX || topInView > viewportHeight + CHANGES_REFILL_MARGIN_PX)) {
    return null;
  }

  const maxEnd = Math.max(0, bodyHeight);
  if (maxEnd <= 0) return null;

  const rawVisStart = -bodyTopInView;
  const rawVisEnd = viewportHeight - bodyTopInView;

  if (prev !== null) {
    const needTop = Math.max(0, Math.min(maxEnd, rawVisStart - CHANGES_REFILL_MARGIN_PX));
    const needBottom = Math.max(0, Math.min(maxEnd, rawVisEnd + CHANGES_REFILL_MARGIN_PX));
    if (prev.startY <= needTop && prev.endY >= needBottom) {
      return prev;
    }
  }

  const startY = Math.max(0, Math.min(maxEnd, Math.floor(rawVisStart - CHANGES_OVERSCAN_PX)));
  const endY = Math.max(0, Math.min(maxEnd, Math.ceil(rawVisEnd + CHANGES_OVERSCAN_PX)));
  if (endY <= startY) return null;
  if (prev !== null && prev.startY === startY && prev.endY === endY) return prev;
  return { startY, endY };
}

export function diffRowCodeSelector(layout: DiffLayout, selectSide: string | undefined): string {
  if (layout === 'split' && selectSide === 'old') return '.cdl-code.cdl-left';
  if (layout === 'split' && selectSide === 'new') return '.cdl-code:not(.cdl-left)';
  return '.cdl-code';
}

export interface MountedRowSelectionMap {
  readonly matched: ReadonlyMap<number, string>;
  readonly mountedIndices: ReadonlySet<number>;
  readonly firstRowIdx: number;
  readonly lastRowIdx: number;
  readonly mountedRowCount: number;
}

export function extractMountedRowSelections(
  root: HTMLElement,
  range: Range,
  codeSelector: string,
): MountedRowSelectionMap {
  const matched = new Map<number, string>();
  const mountedIndices = new Set<number>();
  let firstRowIdx = Number.POSITIVE_INFINITY;
  let lastRowIdx = -1;
  let mountedRowCount = 0;
  const doc = root.ownerDocument;
  for (const row of root.querySelectorAll<HTMLElement>('[data-row-index]')) {
    const idx = Number(row.dataset.rowIndex);
    if (!Number.isFinite(idx)) continue;
    mountedIndices.add(idx);
    if (!range.intersectsNode(row)) continue;
    mountedRowCount++;
    if (idx < firstRowIdx) firstRowIdx = idx;
    if (idx > lastRowIdx) lastRowIdx = idx;
    const cellTexts: string[] = [];
    for (const codeEl of row.querySelectorAll<HTMLElement>(codeSelector)) {
      if (codeEl.classList.contains('is-empty') || !range.intersectsNode(codeEl)) continue;
      const sub = doc.createRange();
      sub.selectNodeContents(codeEl);
      if (range.compareBoundaryPoints(Range.START_TO_START, sub) > 0) sub.setStart(range.startContainer, range.startOffset);
      if (range.compareBoundaryPoints(Range.END_TO_END, sub) < 0) sub.setEnd(range.endContainer, range.endOffset);
      const text = sub.toString();
      if (text !== '' || codeEl.textContent === '') cellTexts.push(text);
    }
    if (cellTexts.length > 0) matched.set(idx, cellTexts.join('\t'));
  }
  return { matched, mountedIndices, firstRowIdx, lastRowIdx, mountedRowCount };
}

export function appendDiffRowTexts(
  parts: string[],
  matched: ReadonlyMap<number, string>,
  fromIdx: number,
  toIdx: number,
  layout: DiffLayout,
  selectSide: string | undefined,
  unifiedRows: readonly UnifiedDiffRow[],
  splitRows: readonly SplitDiffRow[],
  mountedIndices?: ReadonlySet<number>,
): void {
  for (let idx = fromIdx; idx <= toIdx; idx++) {
    const hit = matched.get(idx);
    if (hit !== undefined) {
      parts.push(hit);
      continue;
    }
    if (mountedIndices?.has(idx)) continue;
    if (layout === 'unified') {
      const row = unifiedRows[idx];
      if (row) parts.push(row.text);
    } else {
      const row = splitRows[idx];
      if (!row) continue;
      if (selectSide === 'old') {
        if (row.left) parts.push(row.left.text);
      } else if (selectSide === 'new') {
        if (row.right) parts.push(row.right.text);
      } else {
        const cellTexts: string[] = [];
        if (row.left) cellTexts.push(row.left.text);
        if (row.right) cellTexts.push(row.right.text);
        if (cellTexts.length > 0) parts.push(cellTexts.join('\t'));
      }
    }
  }
}

export function hunkIdOfNode(node: Node | null, root: HTMLElement): string | undefined {
  if (!node || !root.contains(node)) return undefined;
  const el = node instanceof Element ? node : node.parentElement;
  return el?.closest<HTMLElement>('.cfc-hunk[data-hunk-id]')?.dataset.hunkId;
}

export function appendHunksRangeSelection(
  parts: string[],
  hunks: readonly ChangeHunk[],
  firstHunk: number,
  lastHunk: number,
  cardEl: HTMLElement | null,
  range: Range,
  layout: DiffLayout,
  selectSide: string | undefined,
  hideWhitespace: boolean,
  partialStart: boolean,
  partialEnd: boolean,
): void {
  const codeSelector = diffRowCodeSelector(layout, selectSide);
  const mountedHunkEls = new Map<string, HTMLElement>();
  if (cardEl && (partialStart || partialEnd)) {
    for (const el of cardEl.querySelectorAll<HTMLElement>('.cfc-hunk[data-hunk-id]')) {
      const id = el.dataset.hunkId;
      if (id !== undefined) mountedHunkEls.set(id, el);
    }
  }
  const emptyMatched: ReadonlyMap<number, string> = new Map();
  for (let hi = firstHunk; hi <= lastHunk; hi++) {
    const hunk = hunks[hi]!;
    const unified = layout === 'unified'
      ? buildUnifiedRows(hunk, { wordHighlight: false, hideWhitespace })
      : [];
    const split = layout === 'split'
      ? buildSplitRows(hunk, { wordHighlight: false, hideWhitespace })
      : [];
    const rowCount = layout === 'unified' ? unified.length : split.length;
    if (rowCount === 0) continue;

    const hunkEl = mountedHunkEls.get(hunk.id);
    const clipStart = partialStart && hi === firstHunk;
    const clipEnd = partialEnd && hi === lastHunk;
    if (hunkEl && (clipStart || clipEnd)) {
      const rowsEl = hunkEl.querySelector<HTMLElement>('.cdl-rows');
      if (!rowsEl) continue;
      const rowsRange = hunkEl.ownerDocument.createRange();
      rowsRange.selectNodeContents(rowsEl);
      if (
        range.compareBoundaryPoints(Range.START_TO_END, rowsRange) <= 0 ||
        range.compareBoundaryPoints(Range.END_TO_START, rowsRange) >= 0
      ) {
        continue;
      }
      const extracted = extractMountedRowSelections(hunkEl, range, codeSelector);
      const startsAtOrBeforeRows = clipStart && range.compareBoundaryPoints(Range.START_TO_START, rowsRange) <= 0;
      const endsAtOrAfterRows = clipEnd && range.compareBoundaryPoints(Range.END_TO_END, rowsRange) >= 0;
      if (extracted.mountedRowCount === 0 && !startsAtOrBeforeRows && !endsAtOrAfterRows) {
        if (clipEnd) continue;
        if (clipStart && !range.intersectsNode(rowsEl)) continue;
      }
      const fromRow =
        clipStart && !startsAtOrBeforeRows && extracted.firstRowIdx < rowCount
          ? extracted.firstRowIdx
          : 0;
      const toRow =
        clipEnd && !endsAtOrAfterRows
          ? Math.min(rowCount - 1, extracted.lastRowIdx)
          : rowCount - 1;
      if (fromRow > toRow) continue;
      appendDiffRowTexts(parts, extracted.matched, fromRow, toRow, layout, selectSide, unified, split, extracted.mountedIndices);
    } else {
      appendDiffRowTexts(parts, emptyMatched, 0, rowCount - 1, layout, selectSide, unified, split);
    }
  }
}
