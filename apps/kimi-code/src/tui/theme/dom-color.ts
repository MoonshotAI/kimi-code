import { parseColor } from '@moonshot-ai/pi-tui';
import { spansFromAnsi, Theme as DocumentTheme, type StyleColor } from '@moonshot-ai/pi-tui/dom';

import type { ColorPalette } from './colors';
import { currentTheme, type ColorToken } from './theme';

const documentThemes = new WeakMap<ColorPalette, DocumentTheme>();

export function themeColor(token: ColorToken): StyleColor | undefined {
  const [node] = spansFromAnsi(currentTheme.fg(token, 'x'));
  return node === undefined || typeof node === 'string' ? undefined : node.style.color;
}

export function documentTheme(palette: ColorPalette): DocumentTheme {
  let theme = documentThemes.get(palette);
  if (theme === undefined) {
    const tokens = Object.keys(palette) as ColorToken[];
    theme = new DocumentTheme(Object.fromEntries(tokens.map((token) => [token, parseColor(palette[token])])));
    documentThemes.set(palette, theme);
  }
  return theme;
}
