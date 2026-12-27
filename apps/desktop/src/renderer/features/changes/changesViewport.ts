import type { InjectionKey, Ref } from 'vue';
import type { DiffLayout, SplitDiffRow, UnifiedDiffRow } from './diffModel';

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
  readonly firstIdx: number;
  readonly lastIdx: number;
}

export function extractMountedRowSelections(
  root: HTMLElement,
  range: Range,
  codeSelector: string,
): MountedRowSelectionMap {
  const matched = new Map<number, string>();
  let firstIdx = Number.POSITIVE_INFINITY;
  let lastIdx = -1;
  const doc = root.ownerDocument;
  for (const row of root.querySelectorAll<HTMLElement>('[data-row-index]')) {
    const idx = Number(row.dataset.rowIndex);
    const codeEl = row.querySelector<HTMLElement>(codeSelector);
    if (!Number.isFinite(idx) || !codeEl || !range.intersectsNode(codeEl)) continue;
    const sub = doc.createRange();
    sub.selectNodeContents(codeEl);
    if (range.compareBoundaryPoints(Range.START_TO_START, sub) > 0) sub.setStart(range.startContainer, range.startOffset);
    if (range.compareBoundaryPoints(Range.END_TO_END, sub) < 0) sub.setEnd(range.endContainer, range.endOffset);
    matched.set(idx, sub.toString());
    if (idx < firstIdx) firstIdx = idx;
    if (idx > lastIdx) lastIdx = idx;
  }
  return { matched, firstIdx, lastIdx };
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
): void {
  for (let idx = fromIdx; idx <= toIdx; idx++) {
    const hit = matched.get(idx);
    if (hit !== undefined) {
      parts.push(hit);
      continue;
    }
    if (layout === 'unified') {
      const row = unifiedRows[idx];
      if (row) parts.push(row.text);
    } else {
      const row = splitRows[idx];
      const cell = selectSide === 'old' ? row?.left : selectSide === 'new' ? row?.right : (row?.right ?? row?.left);
      if (cell) parts.push(cell.text);
    }
  }
}
