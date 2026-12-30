import { ensureCoreHighlighter } from './lib/shikiCore';
import {
  tokenizeBlocksChunked,
  type HighlightWorkerRequest,
  type HighlightWorkerResponse,
} from './lib/shikiTokens';

type HighlightJobRequest = Extract<HighlightWorkerRequest, { type: 'highlight' }>;

const cancelledIds = new Set<number>();
const pendingJobs: HighlightJobRequest[] = [];
let activeJobId: number | null = null;
let running = false;

const yieldMacrotask = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function post(message: HighlightWorkerResponse): void {
  self.postMessage(message);
}

async function processQueue(): Promise<void> {
  if (running) return;
  running = true;
  try {
    while (pendingJobs.length > 0) {
      const job = pendingJobs.shift()!;
      activeJobId = job.id;
      try {
        const highlighter = await ensureCoreHighlighter(job.lang, job.theme, job.blocks);
        if (cancelledIds.has(job.id)) continue;
        if (highlighter === null) {
          post({ type: 'done', id: job.id });
          continue;
        }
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
        if (completed && !cancelledIds.has(job.id)) {
          post({ type: 'done', id: job.id });
        }
      } catch (error) {
        if (cancelledIds.has(job.id)) continue;
        const message = error instanceof Error ? error.message : String(error);
        post({ type: 'error', id: job.id, message });
      } finally {
        cancelledIds.delete(job.id);
        activeJobId = null;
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
    if (msg.id === activeJobId) {
      cancelledIds.add(msg.id);
    }
    return;
  }
  pendingJobs.push(msg);
  void processQueue();
};
