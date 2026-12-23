import { isDeepStrictEqual } from 'node:util';

import { visibleWidth } from '@moonshot-ai/pi-tui';
import { VirtualTerminal, type VirtualTerminalCell } from '@moonshot-ai/pi-tui/testing';

export interface TextStyle {
  readonly fg: `#${string}` | 'default' | `palette ${number}`;
  readonly bold: boolean;
  readonly dim: boolean;
}

function styleOf({ fgMode, fg, bold, dim }: VirtualTerminalCell): TextStyle {
  if (fgMode === 0) return { fg: 'default', bold, dim };
  if (fgMode === 3) return { fg: `#${fg.toString(16).toUpperCase().padStart(6, '0')}`, bold, dim };
  return { fg: `palette ${fg}`, bold, dim };
}

function cellsShowing(terminal: VirtualTerminal, text: string): VirtualTerminalCell[] {
  for (let y = 0; y < terminal.rows; y++) {
    const cells = Array.from({ length: terminal.columns }, (_, x) => terminal.getCell(x, y)).filter(
      (cell) => cell.width > 0,
    );
    let row = '';
    const starts = cells.map((cell) => {
      const start = row.length;
      row += cell.chars;
      return start;
    });
    const index = row.indexOf(text);
    if (index !== -1) {
      return cells.filter((_, i) => starts[i]! >= index && starts[i]! < index + text.length);
    }
  }
  throw new Error(`"${text}" is not on the terminal`);
}

export async function textStyle(lines: readonly string[], text: string): Promise<TextStyle> {
  const columns = lines.reduce((widest, line) => Math.max(widest, visibleWidth(line)), 1);
  const terminal = new VirtualTerminal(columns, Math.max(1, lines.length), { matchVisibleWidth: true });
  terminal.write(lines.map((line, y) => `\u001B[${y + 1};1H\u001B[0m${line}`).join(''));
  await terminal.flush();
  return screenTextStyle(terminal, text);
}

export function screenTextStyle(terminal: VirtualTerminal, text: string): TextStyle {
  const [first, ...rest] = cellsShowing(terminal, text).map(styleOf);
  const other = rest.find((style) => !isDeepStrictEqual(style, first));
  if (other !== undefined) {
    throw new Error(`"${text}" mixes ${JSON.stringify(first)} with ${JSON.stringify(other)}`);
  }
  return first!;
}
