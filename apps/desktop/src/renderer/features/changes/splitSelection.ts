import type { DiffSide } from './useDiffHighlighter';

export function splitSideAt(target: EventTarget | null): DiffSide | null {
  const cell = target instanceof Element ? target.closest('.cdl-srow > *') : null;
  if (!cell) return null;
  return cell.matches('.cdl-left, .cdl-gut:not(.cdl-right-gut)') ? 'old' : 'new';
}

export function extendSelectionOnSide(target: EventTarget | null, selection: Selection, side: DiffSide): boolean {
  const row = target instanceof Element ? target.closest('.cdl-srow') : null;
  const cell = row?.querySelector(side === 'old' ? '.cdl-code.cdl-left' : '.cdl-code:not(.cdl-left)');
  if (!cell) return false;
  selection.extend(cell, cell.childNodes.length);
  return true;
}

export function splitSelectionText(root: Element, selection: Selection | null, side: DiffSide): string | null {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  const cells = root.querySelectorAll(`.cdl-srow > ${side === 'old' ? '.cdl-code.cdl-left' : '.cdl-code:not(.cdl-left)'}:not(.is-empty)`);
  const lines: string[] = [];
  for (const cell of cells) {
    if (!range.intersectsNode(cell)) continue;
    const part = document.createRange();
    part.selectNodeContents(cell);
    if (range.compareBoundaryPoints(Range.START_TO_START, part) > 0) part.setStart(range.startContainer, range.startOffset);
    if (range.compareBoundaryPoints(Range.END_TO_END, part) < 0) part.setEnd(range.endContainer, range.endOffset);
    const text = part.toString();
    if (text !== '' || cell.textContent === '') lines.push(text);
  }
  return lines.length === 0 ? null : lines.join('\n');
}
