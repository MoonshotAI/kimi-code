/**
 * Theme system public API.
 */

import { getBuiltInPalette } from './colors';
import type { ResolvedPalette } from './colors';
import { loadCustomThemeMerged } from './custom-theme-loader';
import { detectTerminalTheme } from './detect';

export { currentTheme, Theme } from './theme';
export type { ColorToken } from './theme';
export { darkColors, lightColors, getBuiltInPalette } from './colors';
export type { ColorPalette, ResolvedPalette, ResolvedTheme } from './colors';
export { detectTerminalTheme } from './detect';
export { loadCustomTheme, loadCustomThemeMerged, listCustomThemes } from './custom-theme-loader';

/**
 * User-facing theme preference.
 * `'auto'` defers to terminal background detection at startup.
 * `'dark'` / `'light'` are explicit built-in overrides.
 * Any other string is treated as a custom theme name looked up in
 * `~/.kimi-code/themes/<name>.json`.
 */
export type BuiltInTheme = 'dark' | 'light' | 'auto';
export type ThemeName = BuiltInTheme | (string & {});

export function isBuiltInTheme(value: string): value is BuiltInTheme {
  return value === 'dark' || value === 'light' || value === 'auto';
}

/**
 * Resolve a user preference to a concrete palette plus its built-in family.
 *
 * - `'auto'` triggers terminal background detection.
 * - `'dark'` / `'light'` return the built-in palette.
 * - Any other string loads a custom theme from `~/.kimi-code/themes/`;
 *   missing / invalid files fall back to dark palette.
 */
export async function getColorPalette(theme: ThemeName): Promise<ResolvedPalette> {
  if (theme === 'light') return { palette: getBuiltInPalette('light'), resolved: 'light' };
  if (theme === 'dark') return { palette: getBuiltInPalette('dark'), resolved: 'dark' };
  if (theme === 'auto') {
    const detected = await detectTerminalTheme();
    return { palette: getBuiltInPalette(detected), resolved: detected };
  }
  // custom theme
  const custom = await loadCustomThemeMerged(theme);
  if (custom !== null) return { palette: custom.colors, resolved: custom.base };
  return { palette: getBuiltInPalette('dark'), resolved: 'dark' };
}
