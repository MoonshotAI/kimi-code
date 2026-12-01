import { join } from 'node:path';

import Icons from 'unplugin-icons/vite';
import { FileSystemIconLoader } from 'unplugin-icons/loaders';
import type { Plugin } from 'vite';

/**
 * Placeholder for an icon the build cannot resolve (uninstalled collection,
 * unknown icon name). The build throws there; the preload keeps the empty
 * element so a suite that never looks at the artwork still runs.
 */
export const RAW_ICON_FALLBACK = '<svg xmlns="http://www.w3.org/2000/svg"></svg>';

export interface RawIconLoaderOptions {
  readonly repoRoot: string;
  readonly iconsDir: string;
}

/**
 * Resolves `~icons/<set>/<name>?raw` exactly the way the build does: the
 * `kimi-raw-icons` plugin in packages/vite-preset hands the id to
 * unplugin-icons' own `load`, so this asks the same plugin for the same id.
 *
 * The preload used to synthesize the SVG from `icons.json` instead, which
 * pinned the viewBox to `0 0 24 24` and dropped the scaled width/height the
 * loader adds. Real geometry is per icon: `material-icon-theme` alone ships
 * `0 0 16 16`, `0 0 24 24`, `0 0 32 32`, `0 0 300 300`, `0 -960 960 960` and
 * `0 0 3473 3473`, and `ri`/`tabler` declare 24 only at the collection root.
 */
export function createRawIconLoader(options: RawIconLoaderOptions): (specifier: string) => Promise<string> {
  const plugin = [
    Icons({
      compiler: 'vue3',
      customCollections: { kimi: FileSystemIconLoader(options.iconsDir) },
      collectionsNodeResolvePath: options.repoRoot,
    }),
  ]
    .flat()
    .find(
      (candidate): candidate is Plugin =>
        candidate.name === 'unplugin-icons' && typeof candidate.load === 'function',
    );
  if (plugin === undefined || typeof plugin.load !== 'function') {
    throw new Error('unplugin-icons did not provide a load hook');
  }
  const load = plugin.load;

  return async (specifier: string): Promise<string> => {
    let code: string | undefined;
    try {
      const loaded = await load.call({}, specifier);
      code = typeof loaded === 'object' && loaded !== null && 'code' in loaded ? loaded.code : undefined;
    } catch {
      return RAW_ICON_FALLBACK;
    }
    if (code === undefined) return RAW_ICON_FALLBACK;
    const literal = /^export default (.+)$/s.exec(code)?.[1];
    if (literal === undefined) {
      throw new Error(`unplugin-icons returned an unexpected raw module for ${specifier}`);
    }
    const svg: unknown = JSON.parse(literal);
    if (typeof svg !== 'string') {
      throw new TypeError(`unplugin-icons returned a non-string default export for ${specifier}`);
    }
    return svg;
  };
}

/** The icons directory the renderer builds against (`@moonshot-ai/app-client/icons/kimi`). */
export function kimiIconsDir(repoRoot: string): string {
  return join(repoRoot, 'packages/app-client/src/icons/kimi');
}
