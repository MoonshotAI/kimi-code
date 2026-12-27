import type { BundledLanguage } from 'shiki';
import {
  tokenizeBlocksChunked,
  type HighlightWorkerRequest,
  type HighlightWorkerResponse,
  type ShikiTheme,
} from './lib/shikiTokens';

type HighlightJobRequest = Extract<HighlightWorkerRequest, { type: 'highlight' }>;

const cancelledIds = new Set<number>();
const pendingJobs: HighlightJobRequest[] = [];
let running = false;

const yieldMacrotask = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

async function getHighlighter(lang: BundledLanguage, theme: ShikiTheme) {
  const { getSingletonHighlighter } = await import('shiki');
  return getSingletonHighlighter({ themes: [theme], langs: [lang] });
}

function post(message: HighlightWorkerResponse): void {
  self.postMessage(message);
}

async function processQueue(): Promise<void> {
  if (running) return;
  running = true;
  try {
    while (pendingJobs.length > 0) {
      const job = pendingJobs.shift()!;
      if (cancelledIds.delete(job.id)) continue;
      try {
        const highlighter = await getHighlighter(job.lang, job.theme);
        if (cancelledIds.delete(job.id)) continue;
        const completed = await tokenizeBlocksChunked(highlighter, {
          lang: job.lang,
          theme: job.theme,
          blocks: job.blocks,
          firstChunkLines: job.firstChunkLines,
          chunkLines: job.chunkLines,
          mergeAdjacent: job.mergeAdjacent,
          isCancelled: () => cancelledIds.has(job.id),
          yieldTick: yieldMacrotask,
          onChunk: (key, startLine, tokens) => {
            post({ type: 'chunk', id: job.id, key, startLine, tokens });
          },
        });
        cancelledIds.delete(job.id);
        if (completed) {
          post({ type: 'done', id: job.id });
        }
      } catch (error) {
        if (cancelledIds.delete(job.id)) continue;
        const message = error instanceof Error ? error.message : String(error);
        post({ type: 'error', id: job.id, message });
      }
    }
  } finally {
    running = false;
  }
}

self.onmessage = (event: MessageEvent<HighlightWorkerRequest>) => {
  const msg = event.data;
  if (msg.type === 'cancel') {
    const idx = pendingJobs.findIndex((job) => job.id === msg.id);
    if (idx >= 0) {
      pendingJobs.splice(idx, 1);
      return;
    }
    cancelledIds.add(msg.id);
    return;
  }
  pendingJobs.push(msg);
  void processQueue();
};
