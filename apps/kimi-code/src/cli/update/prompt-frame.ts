import { clearLine, cursorTo, moveCursor } from 'node:readline';

import { visibleWidth } from '@moonshot-ai/pi-tui';

export function writePromptFrame(output: NodeJS.WriteStream, lines: readonly string[], previousRows: number): number {
  if (previousRows > 0) moveCursor(output, 0, -(previousRows - 1));
  const width = output.columns || 80;
  let rows = 0;
  for (const line of lines.flatMap(text => text.split('\n'))) {
    if (rows > 0) output.write('\n');
    clearLine(output, 0);
    cursorTo(output, 0);
    output.write(line);
    rows += Math.max(1, Math.ceil(visibleWidth(line) / width));
  }
  return rows;
}
