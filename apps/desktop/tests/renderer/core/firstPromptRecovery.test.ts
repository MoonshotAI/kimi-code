import { afterEach, describe, expect, it, vi } from 'vitest';

import { DaemonKimiWebApi } from '../../../src/renderer/core/api/daemon/client';

function response(data: unknown, code = 0) {
  return new Response(JSON.stringify({ code, data, msg: code ? 'session not found' : '' }), {
    headers: { 'content-type': 'application/json' },
  });
}

afterEach(() => vi.unstubAllGlobals());

describe('starting a conversation after the create request times out', () => {
  it.each([true, false])('waits for the recovered conversation to accept prompts (saved=%s)', async saved => {
    let mark: string | undefined;
    let release!: (response: Response) => void;
    const ready = new Promise<Response>(resolve => { release = resolve; });
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
      const path = new URL(url).pathname;
      calls.push(path);
      if (options.method === 'POST') {
        if (typeof options.body !== 'string') throw new Error('Expected a JSON request');
        mark = JSON.parse(options.body).metadata.client_create_id;
        throw new DOMException('slow write', 'TimeoutError');
      }
      if (path.endsWith('/prompts')) return ready;
      return response({
        items: [{ id: 'new', cwd: '/project', title: 'New', activity: 'idle', archived: false,
          created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', metadata: { client_create_id: mark } }],
        total: 1, has_more: false, next_page_token: null,
      });
    });
    const api = new DaemonKimiWebApi({
      origin: 'http://daemon.test', identity: { clientId: 'test', clientName: 'test', clientVersion: '0', clientUiMode: 'test' },
    });
    try {
      let settled = false;
      const creation = api.createSession({ cwd: '/project', waitForPromptOnRecovery: true }).finally(() => { settled = true; });
      await vi.waitFor(() => expect(calls.at(-1)).toBe('/api/v1/sessions/new/prompts'));
      expect(settled).toBe(false);
      release(saved ? response({ active: null, queued: [] }) : response(undefined, 40401));
      const [result] = await Promise.allSettled([creation]);
      expect(result).toMatchObject(saved
        ? { status: 'fulfilled', value: { id: 'new' } }
        : { status: 'rejected', reason: { code: 40401 } });
      expect(calls).toHaveLength(3);
    } finally {
      api.dispose();
    }
  });
});
