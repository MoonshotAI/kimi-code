import './setup';
import { beforeEach, describe, expect, it, mock } from 'bun:test';

import { hasColors } from '@/lib/text-enrichment';
import { Bridge } from '@/services/bridge';
import { useChatStore } from '@/stores';

const streamChat = mock(async () => ({ done: true }));
const abortChat = mock(async () => ({ aborted: true }));

void mock.module('@/services', () => ({
  Events: { StreamEvent: 'streamEvent' },
  bridge: {
    streamChat,
    abortChat,
    trackFiles: async () => [],
    checkFilesExist: async () => ({}),
    respondApproval: async () => ({ ok: true }),
    respondQuestion: async () => ({ ok: true }),
    resetSession: async () => ({ ok: true }),
    clearTrackedFiles: async () => ({ ok: true }),
    on: () => () => undefined,
  },
}));

interface FakeTimers {
  cleared: () => number;
  live: () => Array<{ fn: () => void; ms: number }>;
  fireAll: () => void;
  restore: () => void;
}

function installFakeTimers(): FakeTimers {
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  const live = new Map<number, { fn: () => void; ms: number }>();
  let sequence = 0;
  let cleared = 0;

  globalThis.setTimeout = ((fn: () => void, ms?: number) => {
    const id = ++sequence;
    live.set(id, { fn, ms: ms ?? 0 });
    return id as unknown as ReturnType<typeof setTimeout>;
  }) as typeof setTimeout;

  globalThis.clearTimeout = ((id: unknown) => {
    if (live.delete(id as number)) cleared += 1;
  }) as typeof clearTimeout;

  return {
    cleared: () => cleared,
    live: () => [...live.values()],
    fireAll: () => {
      for (const entry of [...live.values()]) entry.fn();
    },
    restore: () => {
      globalThis.setTimeout = originalSetTimeout;
      globalThis.clearTimeout = originalClearTimeout;
    },
  };
}

function createBridge() {
  const posted: Array<{ id: string; method: string }> = [];
  const bridge = new Bridge(() => ({
    postMessage: (message: unknown) => {
      posted.push(message as { id: string; method: string });
    },
    getState: () => undefined,
    setState: () => undefined,
  }));
  const deliver = (id: string, result: unknown): void => {
    (bridge as unknown as { handleMessage: (event: { data: unknown }) => void }).handleMessage({
      data: { id, result },
    });
  };
  return { bridge, posted, deliver };
}

describe('bridge request timeouts', () => {
  it('leaves streamChat pending until the host answers a long turn', async () => {
    const { bridge, posted, deliver } = createBridge();
    const scheduled: number[] = [];
    const originalSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
      scheduled.push(ms ?? 0);
      return originalSetTimeout(fn, ms, ...args);
    }) as typeof setTimeout;

    try {
      const pending = bridge.streamChat('hello', 'kimi-test', 'off', false);

      expect(scheduled).toEqual([]);
      expect(posted).toHaveLength(1);

      deliver(posted[0]!.id, { done: true });
      await expect(pending).resolves.toEqual({ done: true });
    } finally {
      globalThis.setTimeout = originalSetTimeout;
    }
  });

  it('still times out ordinary requests', async () => {
    const { bridge, posted, deliver } = createBridge();
    const scheduled: number[] = [];
    const originalSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
      scheduled.push(ms ?? 0);
      return originalSetTimeout(fn, ms, ...args);
    }) as typeof setTimeout;

    try {
      const pending = bridge.getModels();
      expect(scheduled).toEqual([10 * 60 * 1000]);
      deliver(posted[0]!.id, { models: [], defaultModel: null, defaultThinking: false });
      await expect(pending).resolves.toEqual({
        models: [],
        defaultModel: null,
        defaultThinking: false,
      });
    } finally {
      globalThis.setTimeout = originalSetTimeout;
    }
  });
});

describe('hasColors', () => {
  it('answers the same way for the same text on every call', () => {
    expect(hasColors('#ff0000')).toBe(true);
    expect(hasColors('#ff0000')).toBe(true);
    expect(hasColors('rgb(1, 2, 3)')).toBe(true);
    expect(hasColors('rgb(1, 2, 3)')).toBe(true);
    expect(hasColors('plain text')).toBe(false);
    expect(hasColors('plain text')).toBe(false);
  });
});

describe('chat store handshake timer', () => {
  beforeEach(() => {
    streamChat.mockClear();
    abortChat.mockClear();
    useChatStore.setState({
      sessionId: null,
      messages: [],
      isStreaming: false,
      isCompacting: false,
      handshakeReceived: false,
      pendingInput: null,
      queue: [],
      pendingQuestion: null,
    });
  });

  it('restarts the silence window when the host reports progress before the turn', () => {
    const timers = installFakeTimers();
    try {
      useChatStore.getState().sendMessage('hello');
      expect(streamChat).toHaveBeenCalledTimes(1);
      expect(timers.live()).toHaveLength(1);

      useChatStore.getState().processEvent({
        type: 'session_start',
        payload: { sessionId: 'session-1' },
      } as never);

      expect(timers.cleared()).toBe(1);
      expect(timers.live()).toHaveLength(1);
      expect(abortChat).not.toHaveBeenCalled();
    } finally {
      timers.restore();
    }
  });

  it('stops renewing once the turn itself has started', () => {
    const timers = installFakeTimers();
    try {
      useChatStore.getState().sendMessage('hello');
      useChatStore.getState().processEvent({
        type: 'TurnBegin',
        payload: { user_input: 'hello' },
      } as never);

      expect(timers.live()).toHaveLength(0);
      timers.fireAll();
      expect(abortChat).not.toHaveBeenCalled();
    } finally {
      timers.restore();
    }
  });

  it('still cancels a turn the host never acknowledges', () => {
    const timers = installFakeTimers();
    try {
      useChatStore.getState().sendMessage('hello');
      timers.fireAll();

      expect(abortChat).toHaveBeenCalledTimes(1);
    } finally {
      timers.restore();
    }
  });

  it('sends the next queued message without arming a delay', () => {
    const timers = installFakeTimers();
    try {
      useChatStore.setState({
        queue: [{ id: 'queued-1', content: 'second', model: 'kimi-test' }],
      });

      useChatStore.getState().processEvent({
        type: 'stream_complete',
        payload: { result: { status: 'finished' } },
      } as never);

      // Sent on this tick: no timer stands between the terminal event and the
      // next turn.
      expect(streamChat).toHaveBeenCalledTimes(1);
      expect(timers.live().filter((entry) => entry.ms === 50)).toEqual([]);
      expect(useChatStore.getState().queue).toEqual([]);
      expect(useChatStore.getState().pendingInput).toEqual({
        content: 'second',
        model: 'kimi-test',
      });
    } finally {
      timers.restore();
    }
  });
});
