/**
 * Custom theme loader — reads JSON files from `~/.kimi-code/themes/`.
 */

import { readdirSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

import { z } from 'zod';

import { getDataDir } from '#/utils/paths';

import type { ColorPalette, ResolvedTheme } from './colors';
import { getBuiltInPalette } from './colors';

export const CustomThemeSchema = z.object({
  name: z.string().min(1),
  displayName: z.string().optional(),
  /** Built-in palette that unspecified tokens fall back to. Defaults to `dark`. */
  base: z.enum(['dark', 'light']).optional(),
  colors: z.record(z.string(), z.string()).optional(),
});

export type CustomThemeDefinition = z.infer<typeof CustomThemeSchema>;

const HEX_COLOR_REGEX = /^#[0-9a-fA-F]{6}$/;

/**
 * Names reserved for built-in themes. A `dark.json` / `light.json` /
 * `auto.json` file would collide with the built-in value, so it can never be
 * selected as a custom theme — hide it from listings.
 */
const RESERVED_THEME_NAMES: ReadonlySet<string> = new Set(['dark', 'light', 'auto']);

export function getCustomThemesDir(): string {
  return join(getDataDir(), 'themes');
}

interface ParsedCustomTheme {
  readonly base: ResolvedTheme;
  readonly colors: Partial<ColorPalette>;
}

/** A merged custom theme: full palette plus the built-in family it is based on. */
export interface MergedCustomTheme {
  readonly base: ResolvedTheme;
  readonly colors: ColorPalette;
}

async function readCustomTheme(name: string): Promise<ParsedCustomTheme | null> {
  try {
    const content = await Bun.file(join(getCustomThemesDir(), `${name}.json`)).text();
    const parsed = CustomThemeSchema.parse(JSON.parse(content));

    // Invalid hex values are dropped (the token falls back to the base
    // palette). We intentionally do not print here: this loader can run while
    // pi-tui owns the terminal, where raw stdout/stderr writes corrupt the
    // rendered screen. Authoring-time validation lives in the JSON schema.
    const colors = Object.fromEntries(
      Object.entries(parsed.colors ?? {}).filter(([, v]) => HEX_COLOR_REGEX.test(v)),
    ) as Partial<ColorPalette>;

    return { base: parsed.base ?? 'dark', colors };
  } catch {
    return null;
  }
}

export async function loadCustomTheme(name: string): Promise<Partial<ColorPalette> | null> {
  return (await readCustomTheme(name))?.colors ?? null;
}

/** Load a custom theme and merge it onto its base palette (dark unless `base` says otherwise). */
export async function loadCustomThemeMerged(name: string): Promise<MergedCustomTheme | null> {
  const parsed = await readCustomTheme(name);
  if (parsed === null) return null;
  return { base: parsed.base, colors: { ...getBuiltInPalette(parsed.base), ...parsed.colors } };
}

function toThemeNames(files: readonly string[]): string[] {
  return files
    .filter((f) => f.endsWith('.json'))
    .map((f) => f.replace(/\.json$/, ''))
    .filter((name) => !RESERVED_THEME_NAMES.has(name));
}

export async function listCustomThemes(): Promise<string[]> {
  try {
    const entries = await readdir(getCustomThemesDir(), { withFileTypes: true });
    return toThemeNames(entries.filter((e) => e.isFile()).map((e) => e.name));
  } catch {
    return [];
  }
}

/** Synchronous variant for UI paths (e.g. the `/theme` picker) that cannot await. */
export function listCustomThemesSync(): string[] {
  try {
    const entries = readdirSync(getCustomThemesDir(), { withFileTypes: true });
    return toThemeNames(entries.filter((e) => e.isFile()).map((e) => e.name));
  } catch {
    return [];
  }
}
