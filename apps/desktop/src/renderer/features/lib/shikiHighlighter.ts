import type { BundledLanguage } from 'shiki';
import {
  compactTokenLines,
  type HighlightBlockInput,
  type HighlightToken,
  type HighlightWorkerRequest,
  type HighlightWorkerResponse,
  type ShikiTheme,
} from './shikiTokens';

export type { HighlightBlockInput, HighlightToken, ShikiTheme } from './shikiTokens';

export const HIGHLIGHT_WORKER_IDLE_MS = 30_000;
export const DEFAULT_FIRST_CHUNK_LINES = 60;
export const DEFAULT_CHUNK_LINES = 250;

export interface HighlightJobOptions {
  readonly lang: BundledLanguage;
  readonly theme: ShikiTheme;
  readonly blocks: readonly HighlightBlockInput[];
  readonly priority?: number;
  readonly firstChunkLines?: number;
  readonly chunkLines?: number;
  readonly mergeAdjacent?: boolean;
  readonly onChunk: (key: string, startLine: number, tokens: readonly (readonly HighlightToken[])[]) => void;
  readonly onDone?: () => void;
  readonly onError?: (error: unknown) => void;
}

export interface HighlightJobHandle {
  cancel: () => void;
}

interface InternalJob {
  readonly id: number;
  readonly lang: BundledLanguage;
  readonly theme: ShikiTheme;
  readonly blocks: readonly HighlightBlockInput[];
  readonly priority: number;
  readonly firstChunkLines: number;
  readonly chunkLines: number;
  readonly mergeAdjacent: boolean;
  readonly onChunk: HighlightJobOptions['onChunk'];
  readonly onDone?: () => void;
  readonly onError?: (error: unknown) => void;
  cancelled: boolean;
}

let nextJobId = 1;
let worker: Worker | null = null;
let workerFailed = false;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
let activeJob: InternalJob | null = null;
const queue: InternalJob[] = [];

function clearIdleTimer(): void {
  if (idleTimer !== null) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

function teardownWorker(): void {
  clearIdleTimer();
  if (worker === null) return;
  worker.onmessage = null;
  worker.onerror = null;
  worker.onmessageerror = null;
  worker.terminate();
  worker = null;
}

function scheduleIdleTeardown(): void {
  clearIdleTimer();
  if (worker === null || activeJob !== null || queue.length > 0) return;
  idleTimer = setTimeout(() => {
    idleTimer = null;
    if (activeJob === null && queue.length === 0) teardownWorker();
  }, HIGHLIGHT_WORKER_IDLE_MS);
}

let coreModule: typeof import('./shikiCore') | null = null;
let coreModulePromise: Promise<typeof import('./shikiCore')> | null = null;

function loadCoreModule(): Promise<typeof import('./shikiCore')> {
  if (coreModule !== null) return Promise.resolve(coreModule);
  if (coreModulePromise === null) {
    coreModulePromise = import('./shikiCore')
      .then((mod) => {
        coreModule = mod;
        return mod;
      })
      .catch((error: unknown) => {
        coreModulePromise = null;
        throw error;
      });
  }
  return coreModulePromise;
}

async function runOnMainThread(job: InternalJob): Promise<void> {
  if (job.cancelled) return;
  try {
    const { ensureCoreHighlighter } = await loadCoreModule();
    if (job.cancelled) return;
    const highlighter = await ensureCoreHighlighter(job.lang, job.theme, job.blocks);
    if (job.cancelled) return;
    if (highlighter === null) {
      job.onDone?.();
      return;
    }
    for (const block of job.blocks) {
      if (job.cancelled) return;
      if (block.lines.length === 0) continue;
      const result = highlighter.codeToTokens(block.lines.join('\n'), {
        lang: job.lang,
        theme: job.theme,
      });
      if (job.cancelled) return;
      job.onChunk(block.key, 0, compactTokenLines(result.tokens, job.mergeAdjacent));
    }
    if (!job.cancelled) job.onDone?.();
  } catch (error) {
    if (!job.cancelled) job.onError?.(error);
  }
}

function fallbackAllToMainThread(): void {
  const pending: InternalJob[] = [];
  if (activeJob !== null && !activeJob.cancelled) {
    pending.push(activeJob);
  }
  activeJob = null;
  while (queue.length > 0) {
    const next = queue.shift()!;
    if (!next.cancelled) pending.push(next);
  }
  for (const job of pending) {
    void runOnMainThread(job);
  }
}

function handleWorkerFailure(): void {
  workerFailed = true;
  teardownWorker();
  fallbackAllToMainThread();
}

function ensureWorker(): Worker | null {
  if (workerFailed || typeof Worker === 'undefined') return null;
  if (worker !== null) return worker;
  try {
    const instance = new Worker(new URL('../shikiHighlight.worker.ts', import.meta.url), { type: 'module' });
    instance.onmessage = (event: MessageEvent<HighlightWorkerResponse>) => {
      const msg = event.data;
      if (activeJob === null || activeJob.id !== msg.id) return;
      const job = activeJob;
      if (job.cancelled) {
        activeJob = null;
        pumpQueue();
        return;
      }
      if (msg.type === 'chunk') {
        job.onChunk(msg.key, msg.startLine, msg.tokens);
        return;
      }
      activeJob = null;
      try {
        if (msg.type === 'done') {
          job.onDone?.();
        } else {
          job.onError?.(new Error(msg.message));
        }
      } finally {
        pumpQueue();
      }
    };
    instance.onerror = () => handleWorkerFailure();
    instance.onmessageerror = () => handleWorkerFailure();
    worker = instance;
    return instance;
  } catch {
    workerFailed = true;
    return null;
  }
}

function enqueue(job: InternalJob): void {
  let idx = queue.length;
  while (idx > 0 && queue[idx - 1]!.priority < job.priority) idx--;
  queue.splice(idx, 0, job);
}

function pumpQueue(): void {
  clearIdleTimer();
  while (activeJob === null && queue.length > 0) {
    const next = queue.shift()!;
    if (next.cancelled) continue;
    const instance = ensureWorker();
    if (instance === null) {
      void runOnMainThread(next);
      continue;
    }
    activeJob = next;
    const request: HighlightWorkerRequest = {
      type: 'highlight',
      id: next.id,
      lang: next.lang,
      theme: next.theme,
      blocks: next.blocks,
      firstChunkLines: next.firstChunkLines,
      chunkLines: next.chunkLines,
      mergeAdjacent: next.mergeAdjacent,
    };
    try {
      instance.postMessage(request);
    } catch {
      handleWorkerFailure();
      return;
    }
  }
  scheduleIdleTeardown();
}

export function highlightBlocks(options: HighlightJobOptions): HighlightJobHandle {
  const blocks = options.blocks.filter((block) => block.lines.length > 0);
  if (blocks.length === 0) {
    options.onDone?.();
    return { cancel: () => {} };
  }

  const job: InternalJob = {
    id: nextJobId++,
    lang: options.lang,
    theme: options.theme,
    blocks,
    priority: options.priority ?? 1,
    firstChunkLines: options.firstChunkLines ?? DEFAULT_FIRST_CHUNK_LINES,
    chunkLines: options.chunkLines ?? DEFAULT_CHUNK_LINES,
    mergeAdjacent: options.mergeAdjacent ?? true,
    onChunk: options.onChunk,
    onDone: options.onDone,
    onError: options.onError,
    cancelled: false,
  };

  if (workerFailed || typeof Worker === 'undefined') {
    void runOnMainThread(job);
  } else {
    enqueue(job);
    pumpQueue();
  }

  return {
    cancel: () => {
      if (job.cancelled) return;
      job.cancelled = true;
      const queuedIdx = queue.indexOf(job);
      if (queuedIdx >= 0) {
        queue.splice(queuedIdx, 1);
        scheduleIdleTeardown();
        return;
      }
      if (activeJob === job) {
        activeJob = null;
        if (worker !== null) {
          try {
            const cancelRequest: HighlightWorkerRequest = { type: 'cancel', id: job.id };
            worker.postMessage(cancelRequest);
          } catch {
            handleWorkerFailure();
            return;
          }
        }
        pumpQueue();
      }
    },
  };
}

export function resetShikiHighlighter(): void {
  if (activeJob !== null) {
    activeJob.cancelled = true;
    activeJob = null;
  }
  for (const job of queue) job.cancelled = true;
  queue.length = 0;
  teardownWorker();
  coreModule?.resetCoreHighlighter();
  workerFailed = false;
}

export function isShikiWorkerAlive(): boolean {
  return worker !== null;
}
