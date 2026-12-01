import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';
import { kimiRendererViteConfig } from '@moonshot-ai/vite-preset';

import { RAW_ICON_FALLBACK, createRawIconLoader, kimiIconsDir } from './icon-raw-svg';
import { collectIconSpecifiers } from './icon-scan-roots';

const repoRoot = join(import.meta.dirname, '../..');
const iconsDir = kimiIconsDir(repoRoot);
const rawIconSvg = createRawIconLoader({ repoRoot, iconsDir });

/**
 * The build's own path for a `?raw` icon: the `kimi-raw-icons` plugin resolves
 * the id to a virtual module and hands it to unplugin-icons' `load`.
 */
function shippedSvgLoader(): (specifier: string) => Promise<string> {
  const config = kimiRendererViteConfig({ root: join(repoRoot, 'apps/desktop/src/renderer'), iconsDir });
  const plugins = (config.plugins ?? []).flat().filter(Boolean) as any[];
  const rawIcons = plugins.find((plugin) => plugin?.name === 'kimi-raw-icons');
  if (rawIcons === undefined) throw new Error('kimiRendererViteConfig did not provide the kimi-raw-icons plugin');
  return async (specifier: string): Promise<string> => {
    const resolved = rawIcons.resolveId(specifier);
    const loaded = await rawIcons.load.call({}, resolved);
    const code = typeof loaded === 'object' && loaded !== null && 'code' in loaded ? loaded.code : undefined;
    const literal = typeof code === 'string' ? /^export default (.+)$/s.exec(code)?.[1] : undefined;
    if (literal === undefined) throw new Error(`the build produced no raw module for ${specifier}`);
    return JSON.parse(literal) as string;
  };
}

const rawSpecifiers = [
  ...collectIconSpecifiers([
    join(repoRoot, 'packages/app-client/src'),
    join(repoRoot, 'packages/app-composer/src'),
  ]),
]
  .filter((specifier) => specifier.includes('?raw'))
  .toSorted();

describe('the preload resolves raw icons the way the build does', () => {
  test('every raw icon the renderer sources import is byte-identical to the shipped SVG', async () => {
    const shipped = shippedSvgLoader();
    const compared = await Promise.all(
      rawSpecifiers.map(async (specifier) => [specifier, await shipped(specifier), await rawIconSvg(specifier)] as const),
    );
    const mismatched = compared.filter(([, built, preloaded]) => built !== preloaded).map(([specifier]) => specifier);
    expect(mismatched).toEqual([]);
  });

  test('the preload derives each collection viewBox from the icon geometry', async () => {
    // Pinned so a change in unplugin-icons or @iconify/utils that moves both
    // sides at once still fails here.
    const expected: ReadonlyArray<readonly [string, string]> = [
      ['~icons/material-icon-theme/typescript?raw', '0 0 16 16'],
      ['~icons/material-icon-theme/document?raw', '0 0 24 24'],
      ['~icons/material-icon-theme/astro?raw', '0 0 32 32'],
      ['~icons/material-icon-theme/svelte?raw', '0 0 300 300'],
      ['~icons/material-icon-theme/json?raw', '0 -960 960 960'],
      ['~icons/material-icon-theme/editorconfig?raw', '0 0 3473 3473'],
      ['~icons/ri/add-line?raw', '0 0 24 24'],
      ['~icons/tabler/pointer?raw', '0 0 24 24'],
    ];
    for (const [specifier, viewBox] of expected) {
      const svg = await rawIconSvg(specifier);
      expect(svg.startsWith(`<svg viewBox="${viewBox}" width="1.2em" height="1.2em" >`), specifier).toBe(true);
    }
  });

  test('a custom-collection icon keeps the artwork file verbatim', async () => {
    const svg = await rawIconSvg('~icons/kimi/add?raw');
    expect(svg.startsWith('<svg width="24" height="24" viewBox="0 0 24 24"')).toBe(true);
    expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"');
  });

  test('an unresolvable icon falls back to the empty placeholder', async () => {
    expect(await rawIconSvg('~icons/kimi/definitely-not-an-icon?raw')).toBe(RAW_ICON_FALLBACK);
    expect(await rawIconSvg('~icons/definitely-not-a-collection/nope?raw')).toBe(RAW_ICON_FALLBACK);
  });
});
