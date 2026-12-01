import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createDesktopBrowserHostClient } from './host-client';

vi.mock('../diagnostics/track', () => ({ trySendDesktopEvent: vi.fn<() => void>() }));

const HOST_URL = 'http://127.0.0.1:1/';

type FetchMock = ReturnType<typeof vi.fn<(input: unknown, init?: RequestInit) => Promise<Response>>>;

function hangingFetch(): FetchMock {
  return vi.fn<(input: unknown, init?: RequestInit) => Promise<Response>>((_input, init) => new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => {
      const reason: unknown = init.signal?.reason;
      reject(reason instanceof Error ? reason : new Error('aborted'));
    });
  }));
}

let fetchMock: FetchMock;

beforeEach(() => {
  fetchMock = hangingFetch();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('desktop browser host client', () => {
  it('gives up on a host that accepts the request and never answers', async () => {
    const client = createDesktopBrowserHostClient(HOST_URL, 'token', { controlTimeoutMs: 20 });
    try {
      await expect(client.refresh()).rejects.toThrow('Browser host /state timed out after 20ms');
    } finally {
      client.close();
    }
  });

  it('issues a fresh request after a timed-out refresh instead of joining the hung one', async () => {
    const client = createDesktopBrowserHostClient(HOST_URL, 'token', { controlTimeoutMs: 20 });
    try {
      await expect(client.refresh()).rejects.toThrow('timed out');
      const callsAfterFirst = fetchMock.mock.calls.length;
      await expect(client.refresh()).rejects.toThrow('timed out');
      expect(fetchMock.mock.calls.length).toBe(callsAfterFirst + 1);
    } finally {
      client.close();
    }
  });

  it('leaves a run request bounded only by the caller signal', async () => {
    const controller = new AbortController();
    const client = createDesktopBrowserHostClient(HOST_URL, 'token', { controlTimeoutMs: 20 });
    try {
      const pending = client.run({ operation: 'browser.get_history', protocol: 'kimi.browser/1.0.0' }, controller.signal, 'session-1', undefined);
      await Promise.resolve();
      const runCall = fetchMock.mock.calls.at(-1);
      expect(runCall?.[1]?.signal).toBe(controller.signal);
      controller.abort();
      await expect(pending).rejects.toBeDefined();
    } finally {
      client.close();
    }
  });
});
