import { parseColor } from '@moonshot-ai/pi-tui';
import { Theme as DocumentTheme } from '@moonshot-ai/pi-tui/dom';

import { contrastingTextColor } from './color-mix';
import type { ColorPalette } from './colors';
import type { ColorToken } from './theme';

const documentThemes = new WeakMap<ColorPalette, DocumentTheme>();

export function documentTheme(palette: ColorPalette): DocumentTheme {
  let theme = documentThemes.get(palette);
  if (theme === undefined) {
    const tokens = Object.keys(palette) as ColorToken[];
    theme = new DocumentTheme({
      ...Object.fromEntries(tokens.map((token) => [token, parseColor(palette[token])])),
      primaryForeground: parseColor(contrastingTextColor(palette.primary)),
    });
    documentThemes.set(palette, theme);
  }
  return theme;
}
