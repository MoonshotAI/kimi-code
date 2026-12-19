import type { Color } from '@moonshot-ai/pi-tui';
import { spansFromAnsi } from '@moonshot-ai/pi-tui/dom';

import { currentTheme, type ColorToken } from './theme';

export function themeColor(token: ColorToken): Color | undefined {
  const [node] = spansFromAnsi(currentTheme.fg(token, 'x'));
  return node === undefined || typeof node === 'string' ? undefined : node.style.color;
}
