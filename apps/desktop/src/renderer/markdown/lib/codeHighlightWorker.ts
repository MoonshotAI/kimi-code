import { WorkerPoolManager } from '@pierre/diffs/worker';
import DiffsWorker from '@pierre/diffs/worker/worker-portable.js?worker';
import { markRaw } from 'vue';

import { MARKDOWN_CODE_THEME, MARKDOWN_CODE_THEME_DARK } from './codeTheme';

export const MAIN_THREAD_CODE_CHARS = 1000;

let pool: WorkerPoolManager | undefined;

export function codeHighlightPool(codeChars: number): WorkerPoolManager | undefined {
  if (codeChars <= MAIN_THREAD_CODE_CHARS || typeof Worker === 'undefined') return undefined;
  pool ??= markRaw(new WorkerPoolManager(
    { workerFactory: () => new DiffsWorker(), poolSize: 1, mainThreadMaxCharacters: MAIN_THREAD_CODE_CHARS },
    { theme: { dark: MARKDOWN_CODE_THEME_DARK, light: MARKDOWN_CODE_THEME } },
  ));
  return pool;
}
