import { spansFromAnsi, type StyleColor } from '@moonshot-ai/pi-tui/dom';

import { currentTheme, type ColorToken } from './theme';

export function themeColor(token: ColorToken): StyleColor | undefined {
  const [node] = spansFromAnsi(currentTheme.fg(token, 'x'));
  return node === undefined || typeof node === 'string' ? undefined : node.style.color;
}
