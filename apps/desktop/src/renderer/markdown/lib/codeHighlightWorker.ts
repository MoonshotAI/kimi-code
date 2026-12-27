import { WorkerPoolManager } from '@pierre/diffs/worker';
import workerUrl from '@pierre/diffs/worker/worker-portable.js?url';
import { markRaw } from 'vue';

import { MARKDOWN_CODE_THEME, MARKDOWN_CODE_THEME_DARK } from './codeTheme';

export const MAIN_THREAD_CODE_CHARS = 1000;
export const WORKER_IDLE_MS = 30_000;
export const CACHEABLE_CODE_CHARS = MAIN_THREAD_CODE_CHARS;

let pool: WorkerPoolManager | undefined;

interface CacheableFileLike {
  name?: string;
  lang?: string;
  contents?: string;
  cacheKey?: string | null;
}

function computeCodeCacheKey(file: CacheableFileLike): string | undefined {
  if (typeof file.contents !== 'string' || file.contents.length > CACHEABLE_CODE_CHARS) return undefined;
  const lang = file.lang ?? '';
  const name = file.name ?? '';
  return `${lang.length}:${lang}:${name.length}:${name}:${file.contents}`;
}

export function assignCodeCacheKey(file: CacheableFileLike): void {
  const descriptor = Object.getOwnPropertyDescriptor(file, 'cacheKey');
  if (descriptor !== undefined) {
    if (descriptor.get !== undefined || !descriptor.configurable) return;
  } else if (!Object.isExtensible(file)) {
    return;
  }
  if (file.cacheKey !== undefined && file.cacheKey !== null) return;
  if (typeof file.contents !== 'string' || file.contents.length > CACHEABLE_CODE_CHARS) return;
  Object.defineProperty(file, 'cacheKey', {
    configurable: true,
    enumerable: false,
    get(this: CacheableFileLike): string | undefined {
      return computeCodeCacheKey(this);
    },
    set(this: CacheableFileLike, value: string | undefined) {
      Object.defineProperty(this, 'cacheKey', {
        configurable: true,
        enumerable: true,
        writable: true,
        value,
      });
    },
  });
}

function startPool(): WorkerPoolManager {
  const started = markRaw(new WorkerPoolManager(
    { workerFactory: () => new Worker(workerUrl), poolSize: 1, mainThreadMaxCharacters: MAIN_THREAD_CODE_CHARS },
    { theme: { dark: MARKDOWN_CODE_THEME_DARK, light: MARKDOWN_CODE_THEME } },
  ));
  if (typeof started.getFileResultCache === 'function') {
    const originalGetFileResultCache = started.getFileResultCache.bind(started);
    started.getFileResultCache = (file) => {
      assignCodeCacheKey(file);
      return originalGetFileResultCache(file);
    };
  }
  let idle: ReturnType<typeof setTimeout> | undefined;
  const isIdle = () => {
    const { managerState, queuedTasks, activeTasks } = started.getStats();
    return managerState === 'initialized' && queuedTasks === 0 && activeTasks === 0;
  };
  started.subscribeToStatChanges(() => {
    clearTimeout(idle);
    if (!isIdle()) return;
    idle = setTimeout(() => {
      if (isIdle()) started.terminate();
    }, WORKER_IDLE_MS);
  });
  return started;
}

export function codeHighlightPool(codeChars: number): WorkerPoolManager | undefined {
  if (codeChars <= MAIN_THREAD_CODE_CHARS || typeof Worker === 'undefined') return undefined;
  pool ??= startPool();
  if (!pool.isWorkingPool() && !pool.getStats().workersFailed) pool.initialize().catch(() => {});
  return pool;
}
