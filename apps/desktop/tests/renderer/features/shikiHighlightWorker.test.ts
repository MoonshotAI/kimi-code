// @vitest-environment jsdom
import { deferred } from '@moonshot-ai/testkit/fixtures';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ChunkHighlighter,
  HighlightWorkerRequest,
  HighlightWorkerResponse,
} from '../../../src/renderer/features/lib/shikiTokens';

const ensureCoreHighlighterMock = vi.hoisted(() => vi.fn());

vi.mock('../../../src/renderer/features/lib/shikiCore', () => ({
  ensureCoreHighlighter: ensureCoreHighlighterMock,
}));

function makeFakeHighlighter(onTokenize?: (code: string) => void): ChunkHighlighter {
  return {
    codeToTokens(code, options) {
      onTokenize?.(code);
      const color = options.theme === 'github-dark' ? '#ff7b72' : '#cf222e';
      return {
        tokens: code.split('\n').map((content) => [{ content, color, offset: 0 }]),
        fg: color,
        bg: '#000000',
        themeName: options.theme,
        rootStyle: undefined,
        grammarState: undefined,
      };
    },
  };
}

let posted: HighlightWorkerResponse[];
let originalPostMessage: typeof self.postMessage;

async function loadWorker(): Promise<(event: MessageEvent<HighlightWorkerRequest>) => void> {
  vi.resetModules();
  await import('../../../src/renderer/features/shikiHighlight.worker');
  return self.onmessage as (event: MessageEvent<HighlightWorkerRequest>) => void;
}

function send(handler: (event: MessageEvent<HighlightWorkerRequest>) => void, data: HighlightWorkerRequest): void {
  handler({ data } as MessageEvent<HighlightWorkerRequest>);
}

beforeEach(() => {
  posted = [];
  ensureCoreHighlighterMock.mockReset();
  originalPostMessage = self.postMessage;
  self.postMessage = ((msg: HighlightWorkerResponse) => {
    posted.push(msg);
  }) as typeof self.postMessage;
});

afterEach(() => {
  self.onmessage = null;
  self.postMessage = originalPostMessage;
  vi.restoreAllMocks();
});

describe('shikiHighlight.worker direct queue and cancellation behavior', () => {
  it('removes queued jobs on cancel before they start and processes remaining jobs in FIFO order', async () => {
    const firstGate = deferred<ChunkHighlighter | null>();
    const requestedLangs: string[] = [];
    ensureCoreHighlighterMock.mockImplementation((lang: string) => {
      requestedLangs.push(lang);
      if (requestedLangs.length === 1) return firstGate.promise;
      return Promise.resolve(makeFakeHighlighter());
    });

    const onmessage = await loadWorker();
    send(onmessage, {
      type: 'highlight',
      id: 1,
      lang: 'ts',
      theme: 'github-dark',
      blocks: [{ key: 'plain', lines: ['const a = 1;'] }],
      firstChunkLines: 10,
      chunkLines: 10,
      mergeAdjacent: true,
    });
    send(onmessage, {
      type: 'highlight',
      id: 2,
      lang: 'py',
      theme: 'github-dark',
      blocks: [{ key: 'plain', lines: ['x = 2'] }],
      firstChunkLines: 10,
      chunkLines: 10,
      mergeAdjacent: true,
    });
    send(onmessage, {
      type: 'highlight',
      id: 3,
      lang: 'go',
      theme: 'github-light',
      blocks: [{ key: 'plain', lines: ['var z = 3'] }],
      firstChunkLines: 10,
      chunkLines: 10,
      mergeAdjacent: true,
    });
    send(onmessage, { type: 'cancel', id: 2 });

    firstGate.resolve(makeFakeHighlighter());

    await vi.waitFor(() => {
      expect(posted.some((m) => m.type === 'done' && m.id === 3)).toBe(true);
    });

    expect(requestedLangs).toEqual(['ts', 'go']);
    expect(posted.some((m) => m.id === 2)).toBe(false);
    expect(posted.map((m) => `${m.id}:${m.type}`)).toEqual(['1:chunk', '1:done', '3:chunk', '3:done']);
  });

  it('cancels an active job while loading core highlighter and mid-stream between chunks without emitting done', async () => {
    const loadGate = deferred<ChunkHighlighter | null>();
    let handlerRef: ((event: MessageEvent<HighlightWorkerRequest>) => void) | null = null;
    let secondChunks = 0;

    ensureCoreHighlighterMock
      .mockReturnValueOnce(loadGate.promise)
      .mockResolvedValueOnce(
        makeFakeHighlighter(() => {
          secondChunks++;
          if (secondChunks === 1) {
            send(handlerRef!, { type: 'cancel', id: 11 });
          }
        }),
      )
      .mockResolvedValueOnce(makeFakeHighlighter());

    const onmessage = await loadWorker();
    handlerRef = onmessage;

    send(onmessage, {
      type: 'highlight',
      id: 10,
      lang: 'ts',
      theme: 'github-dark',
      blocks: [{ key: 'plain', lines: ['const cancelledWhileLoading = true;'] }],
      firstChunkLines: 1,
      chunkLines: 1,
      mergeAdjacent: true,
    });
    send(onmessage, { type: 'cancel', id: 10 });

    send(onmessage, {
      type: 'highlight',
      id: 11,
      lang: 'ts',
      theme: 'github-dark',
      blocks: [{ key: 'plain', lines: ['line 1', 'line 2', 'line 3'] }],
      firstChunkLines: 1,
      chunkLines: 1,
      mergeAdjacent: true,
    });

    send(onmessage, {
      type: 'highlight',
      id: 12,
      lang: 'ts',
      theme: 'github-light',
      blocks: [{ key: 'plain', lines: ['const finalLine = 12;'] }],
      firstChunkLines: 10,
      chunkLines: 10,
      mergeAdjacent: true,
    });

    loadGate.resolve(makeFakeHighlighter());

    await vi.waitFor(() => {
      expect(posted.some((m) => m.type === 'done' && m.id === 12)).toBe(true);
    });

    expect(posted.some((m) => m.id === 10)).toBe(false);
    expect(posted.some((m) => m.id === 11 && m.type === 'done')).toBe(false);
    expect(secondChunks).toBe(1);
    expect(posted.filter((m) => m.id === 12).map((m) => m.type)).toEqual(['chunk', 'done']);
  });

  it('handles unsupported languages and loader errors cleanly while continuing to drain the queue', async () => {
    ensureCoreHighlighterMock
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error('wasm failed'))
      .mockResolvedValueOnce(makeFakeHighlighter());

    const onmessage = await loadWorker();
    send(onmessage, {
      type: 'highlight',
      id: 20,
      lang: 'ts',
      theme: 'github-light',
      blocks: [{ key: 'plain', lines: ['x'] }],
      firstChunkLines: 10,
      chunkLines: 10,
      mergeAdjacent: true,
    });
    send(onmessage, {
      type: 'highlight',
      id: 21,
      lang: 'ts',
      theme: 'github-light',
      blocks: [{ key: 'plain', lines: ['y'] }],
      firstChunkLines: 10,
      chunkLines: 10,
      mergeAdjacent: true,
    });
    send(onmessage, {
      type: 'highlight',
      id: 22,
      lang: 'ts',
      theme: 'github-light',
      blocks: [{ key: 'plain', lines: ['z'] }],
      firstChunkLines: 10,
      chunkLines: 10,
      mergeAdjacent: true,
    });

    await vi.waitFor(() => {
      expect(posted.some((m) => m.type === 'done' && m.id === 22)).toBe(true);
    });

    expect(posted.map((m) => (m.type === 'error' ? `${m.id}:error:${m.message}` : `${m.id}:${m.type}`))).toEqual([
      '20:done',
      '21:error:wasm failed',
      '22:chunk',
      '22:done',
    ]);
  });
});
