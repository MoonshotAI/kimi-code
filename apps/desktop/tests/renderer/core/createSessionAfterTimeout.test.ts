import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DaemonKimiWebApi } from '../../../src/renderer/core/api/daemon/client';
import type { WireSession } from '../../../src/renderer/core/api/daemon/wire';
import { isDaemonTimeoutError } from '../../../src/renderer/core/api/errors';

const send = vi.fn<typeof fetch>();

function answer(data: unknown): Response {
  return new Response(JSON.stringify({ code: 0, msg: '', data }), { status: 200, headers: { 'content-type': 'application/json' } });
}

function timedOut(): Promise<Response> {
  return Promise.reject(new DOMException('The operation timed out.', 'TimeoutError'));
}

function wireSession(id: string, metadata?: Record<string, unknown>): WireSession {
  return {
    id,
    cwd: '/repo',
    title: 'New session',
    created_at: '2026-12-25T00:00:00.000Z',
    updated_at: '2026-12-25T00:00:00.000Z',
    activity: 'idle',
    archived: false,
    ...(metadata === undefined ? {} : { metadata }),
  } as WireSession;
}

function page(items: readonly WireSession[]): Response {
  return answer({ items, has_more: false, next_page_token: null, total: items.length });
}

function createApi(): DaemonKimiWebApi {
  return new DaemonKimiWebApi({
    origin: 'http://daemon.test',
    identity: { clientId: 'web_test', clientName: 'test', clientVersion: '0.0.0', clientUiMode: 'test' },
  });
}

function requests(method: string): string[] {
  return send.mock.calls.filter(([, init]) => (init?.method ?? 'GET') === method).map(([url]) => url as string);
}

function sentMark(): unknown {
  const [, init] = send.mock.calls.find(([, request]) => request?.method === 'POST')!;
  return (JSON.parse(init!.body as string) as { metadata: Record<string, unknown> }).metadata['client_create_id'];
}

beforeEach(() => {
  vi.useFakeTimers();
  send.mockReset();
  vi.stubGlobal('fetch', send);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('creating a session whose answer does not arrive in time', () => {
  it('returns the session the server made in the meantime, found by the mark sent with the request', async () => {
    let listed = 0;
    send.mockImplementation((_url, init) => {
      if (init?.method === 'POST') return timedOut();
      listed += 1;
      const mine = wireSession('made-late', { client_create_id: sentMark() });
      return Promise.resolve(page(listed < 3 ? [wireSession('someone-elses', { client_create_id: 'other' })] : [wireSession('unmarked'), mine]));
    });
    const api = createApi();

    const created = api.createSession({ cwd: '/repo' });
    await vi.advanceTimersByTimeAsync(10_000);

    await expect(created).resolves.toMatchObject({ id: 'made-late' });
    expect(typeof sentMark()).toBe('string');
    expect(requests('POST'), 'the request is not sent a second time').toHaveLength(1);
    expect(listed, 'it stops looking once the session is found').toBe(3);
  });

  it('reports the timeout when the server never made the session', async () => {
    send.mockImplementation((_url, init) => (init?.method === 'POST' ? timedOut() : Promise.resolve(page([wireSession('unrelated')]))));
    const api = createApi();

    const created = api.createSession({ cwd: '/repo' }).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(120_000);

    expect(isDaemonTimeoutError(await created)).toBe(true);
    expect(requests('POST')).toHaveLength(1);
    expect(requests('GET').length, 'it looked for the session before giving up').toBeGreaterThan(1);
  });

  it('reports the timeout when looking for the session fails too', async () => {
    send.mockImplementation(() => timedOut());
    const api = createApi();

    const created = api.createSession({ cwd: '/repo' }).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(120_000);

    const error = await created;
    expect(isDaemonTimeoutError(error)).toBe(true);
    expect((error as { path: string }).path, 'the error is the one of the create request').toBe('/sessions');
    expect((error as { method: string }).method).toBe('POST');
  });

  it('gives up 30 seconds after the create request timed out, even when a lookup never answers', async () => {
    send.mockImplementation((_url, init) => {
      if (init?.method === 'POST') return timedOut();
      return new Promise<Response>((_resolve, reject) => {
        init!.signal!.addEventListener('abort', () => reject(new DOMException('The operation was aborted.', 'AbortError')));
      });
    });
    const api = createApi();
    let settled = false;

    const created = api.createSession({ cwd: '/repo' }).catch((error: unknown) => error).finally(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(29_000);
    expect(settled, 'it is still looking after 29 seconds').toBe(false);
    await vi.advanceTimersByTimeAsync(1_500);

    expect(settled, 'it has given up by 30.5 seconds').toBe(true);
    expect(isDaemonTimeoutError(await created)).toBe(true);
  });

  it('looks only in the project the session was created in, and everywhere when the session gets its own worktree', async () => {
    send.mockImplementation((_url, init) => (init?.method === 'POST' ? timedOut() : Promise.resolve(page([wireSession('made-late', { client_create_id: sentMark() })]))));
    const api = createApi();

    await api.createSession({ cwd: '/repo', workspaceId: 'wd_one' });
    expect(new URL(requests('GET').at(-1)!).searchParams.get('workspace_id')).toBe('wd_one');

    send.mockClear();
    await api.createSession({ cwd: '/repo', workspaceId: 'wd_one', worktree: { sourceBranch: 'main', includeLocalChanges: false, useRemote: false } });
    expect(new URL(requests('GET').at(-1)!).searchParams.has('workspace_id')).toBe(false);
  });

  it('does not look for a session after an error that is not a timeout', async () => {
    send.mockImplementation(() => Promise.reject(new TypeError('Failed to fetch')));
    const api = createApi();

    await expect(api.createSession({ cwd: '/repo' })).rejects.toThrow('Network error calling POST /sessions');
    expect(requests('GET')).toEqual([]);
  });
});
