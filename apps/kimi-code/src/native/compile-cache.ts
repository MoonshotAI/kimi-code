import { lstat, readdir, rm, utimes } from 'node:fs/promises';
import { enableCompileCache } from 'node:module';
import { join } from 'node:path';

import { getNativeCacheBase, type CacheBaseOptions } from './cache-base';

export const UNUSED_COMPILE_CACHE_MS = 7 * 24 * 60 * 60 * 1000;

const VERSION_DIR_PATTERN = /^\d+\.\d+\.\d+/;

export interface PruneCompileCacheOptions extends CacheBaseOptions {
  readonly now?: number;
}

export function getCompileCacheRoot(options: CacheBaseOptions = {}): string {
  return join(getNativeCacheBase(options), 'compile');
}

export function startCompileCache(version: string, env: NodeJS.ProcessEnv = process.env): void {
  if (env['NODE_V8_COVERAGE'] !== undefined) return;
  enableCompileCache(join(getCompileCacheRoot({ env }), version));
}

export async function pruneUnusedCompileCaches(version: string, options: PruneCompileCacheOptions = {}): Promise<string[]> {
  const root = getCompileCacheRoot(options);
  const now = options.now ?? Date.now();
  const removed: string[] = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !VERSION_DIR_PATTERN.test(entry.name)) continue;
    const path = join(root, entry.name);
    if (entry.name === version) {
      await utimes(path, new Date(now), new Date(now));
      continue;
    }
    if (now - (await lstat(path)).mtimeMs < UNUSED_COMPILE_CACHE_MS) continue;
    await rm(path, { recursive: true, force: true });
    removed.push(path);
  }
  return removed;
}
