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
  cacheKey?: string;
}

export function assignCodeCacheKey(file: CacheableFileLike): void {
  if (file.cacheKey != null || typeof file.contents !== 'string' || file.contents.length > CACHEABLE_CODE_CHARS) return;
  const lang = file.lang ?? '';
  const name = file.name ?? '';
  file.cacheKey = `${lang.length}:${lang}:${name.length}:${name}:${file.contents}`;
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
