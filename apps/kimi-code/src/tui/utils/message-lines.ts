import { truncateToWidth } from '@moonshot-ai/pi-tui';
import { renderElementToAnsiLines, type Box, type Element } from '@moonshot-ai/pi-tui/dom';

function isImageLine(line: string): boolean {
  return line.includes('\u001B_G') || line.includes('\u001B]1337;File=');
}

export function renderMessageLines(element: Box, width: number, markerWidth: number): string[] {
  const layoutWidth = Math.max(width, markerWidth + 1);
  const lines = renderElementToAnsiLines(element, layoutWidth);
  if (layoutWidth === width) return lines;
  return lines.map((line) => (isImageLine(line) ? line : truncateToWidth(line, width, '…')));
}

export function setBoxChildren(box: Box, desired: readonly Element[]): void {
  const current = box.children;
  if (current.length === desired.length && desired.every((child, index) => current[index] === child)) {
    return;
  }
  box.replaceChildren(...desired);
}
