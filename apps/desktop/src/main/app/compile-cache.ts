import { readdir, rm, stat } from 'node:fs/promises';
import * as nodeModule from 'node:module';
import { join } from 'node:path';

const CACHE_DIR_NAME = 'main-compile-cache';
const MAX_CACHE_BYTES = 96 * 1024 * 1024;

type CompileCacheApi = Pick<typeof nodeModule, 'enableCompileCache' | 'constants'>;

interface CompileCacheLogger {
  info(message: string): void;
  warn(message: string): void;
}

export interface CompileCacheOptions {
  readonly userDataDir: string;
  readonly version: string;
  readonly packaged: boolean;
  readonly log: CompileCacheLogger;
  readonly api?: CompileCacheApi;
}

export interface MainCompileCache {
  readonly dir: string;
  pruneAfterStartup(onStartupStep: (listener: (entry: { step: string }) => void) => () => void): void;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function pruneCompileCache(root: string, version: string, maxBytes = MAX_CACHE_BYTES): Promise<string[]> {
  const removed: string[] = [];
  const entries = await readdir(root, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === version) continue;
    await rm(join(root, entry.name), { recursive: true, force: true });
    removed.push(entry.name);
  }
  if (!entries.some((entry) => entry.name === version && entry.isDirectory())) return removed;

  const files = (await readdir(join(root, version), { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
  let total = 0;
  for (const file of files) {
    total += (await stat(file)).size;
    if (total <= maxBytes) continue;
    for (const path of files) await rm(path, { force: true });
    removed.push(version);
    break;
  }
  return removed;
}

export function enableMainCompileCache(options: CompileCacheOptions): MainCompileCache | undefined {
  const { log, version } = options;
  if (!options.packaged) return undefined;
  const api = options.api ?? nodeModule;
  const root = join(options.userDataDir, CACHE_DIR_NAME);
  const dir = join(root, version);
  try {
    const result = api.enableCompileCache(dir);
    if (result.status !== api.constants.compileCacheStatus.ENABLED) {
      log.info(`[compile-cache] not enabled status=${result.status}${result.message === undefined ? '' : ` ${result.message}`}`);
      return undefined;
    }
  } catch (error) {
    log.warn(`[compile-cache] enable failed: ${messageOf(error)}`);
    return undefined;
  }

  const prune = async (): Promise<void> => {
    try {
      const removed = await pruneCompileCache(root, version);
      if (removed.length > 0) log.info(`[compile-cache] removed ${removed.join(', ')}`);
    } catch (error) {
      log.warn(`[compile-cache] prune failed: ${messageOf(error)}`);
    }
  };

  return {
    dir,
    pruneAfterStartup(onStartupStep) {
      const stop = onStartupStep((entry) => {
        if (entry.step !== 'ui-ready') return;
        stop();
        void prune();
      });
    },
  };
}
