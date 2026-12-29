import { truncateToWidth } from '@moonshot-ai/pi-tui';
import { renderElementToAnsiLines, type Box, type Element, type TextBlock } from '@moonshot-ai/pi-tui/dom';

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

export function streamText(block: TextBlock, text: string): void {
  const shown = block.textContent;
  if (!text.startsWith(shown)) block.textContent = text;
  else if (text.length > shown.length) block.append(text.slice(shown.length));
}

export function isWhitespaceCode(code: number): boolean {
  if (code <= 0x20) return code === 0x20 || (code >= 0x09 && code <= 0x0d);
  if (code < 0x00a0) return false;
  return (
    code === 0x00a0 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000 ||
    code === 0xfeff
  );
}
