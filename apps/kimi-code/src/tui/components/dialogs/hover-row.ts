import { truncateToWidth, visibleWidth } from '@moonshot-ai/pi-tui';

import { bgHex } from '#/tui/theme';

export function paintHoverRow(line: string, width: number, background: string): string {
  const clipped = truncateToWidth(line, width);
  const padding = ' '.repeat(Math.max(0, width - visibleWidth(clipped)));
  return bgHex(background)(clipped + padding);
}
