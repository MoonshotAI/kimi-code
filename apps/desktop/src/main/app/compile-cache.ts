import { readdirSync, rmSync, statSync } from 'node:fs';
import * as nodeModule from 'node:module';
import { join } from 'node:path';

const CACHE_DIR_NAME = 'main-compile-cache';
const FLUSH_DELAY_MS = 3000;
const MAX_CACHE_BYTES = 96 * 1024 * 1024;

type CompileCacheApi = Pick<typeof nodeModule, 'enableCompileCache' | 'flushCompileCache' | 'constants'>;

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
  flushSoonAfter(onStartupStep: (listener: (entry: { step: string }) => void) => () => void): void;
  flush(): void;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sizeOf(dir: string): number {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    total += entry.isDirectory() ? sizeOf(path) : statSync(path).size;
  }
  return total;
}

export function pruneCompileCache(root: string, version: string, maxBytes = MAX_CACHE_BYTES): string[] {
  const removed: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.name === version) continue;
    rmSync(join(root, entry.name), { recursive: true, force: true });
    removed.push(entry.name);
  }
  const current = join(root, version);
  if (sizeOf(current) > maxBytes) {
    rmSync(current, { recursive: true, force: true });
    removed.push(version);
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

  const flush = (): void => {
    try {
      api.flushCompileCache();
      const removed = pruneCompileCache(root, version);
      if (removed.length > 0) log.info(`[compile-cache] removed ${removed.join(', ')}`);
    } catch (error) {
      log.warn(`[compile-cache] flush failed: ${messageOf(error)}`);
    }
  };

  return {
    dir,
    flush,
    flushSoonAfter(onStartupStep) {
      const stop = onStartupStep((entry) => {
        if (entry.step !== 'ui-ready') return;
        stop();
        setTimeout(flush, FLUSH_DELAY_MS).unref();
      });
    },
  };
}
