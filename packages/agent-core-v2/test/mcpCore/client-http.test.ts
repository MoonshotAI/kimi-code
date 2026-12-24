import { afterEach, describe, expect, it, vi } from 'vitest';

import { ErrorCodes, Error2 } from '#/errors';
import {
  buildMcpHttpHeaders,
  HttpMcpClient,
  isSseReconnectionExhaustedError,
  isUnauthorizedTransportError,
} from '#/mcpCore/client-http';
import { ReplaceableHttpMcpClient } from '#/mcpCore/client-http-replaceable';

import { deferred } from '@moonshot-ai/testkit/fixtures';

import { startEchoHttpMcpServer } from './stubs';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
});

function expectConfigInvalid(fn: () => unknown): void {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(Error2);
    expect((error as Error2).code).toBe(ErrorCodes.CONFIG_INVALID);
    return;
  }
  throw new Error('expected function to throw');
}

describe('buildMcpHttpHeaders', () => {
  it('returns undefined when no headers and no bearer are configured', () => {
    expect(
      buildMcpHttpHeaders({ transport: 'http', url: 'https://x.example.com' }, () => undefined),
    ).toBeUndefined();
  });

  it('passes through configured static headers', () => {
    expect(
      buildMcpHttpHeaders(
        { transport: 'http', url: 'https://x.example.com', headers: { 'X-Tenant': 'kimi' } },
        () => undefined,
      ),
    ).toEqual({ 'X-Tenant': 'kimi' });
  });

  it('injects Authorization Bearer when env lookup yields a token', () => {
    expect(
      buildMcpHttpHeaders(
        { transport: 'http', url: 'https://x.example.com', bearerTokenEnvVar: 'TOK' },
        (name) => (name === 'TOK' ? 'secret' : undefined),
      ),
    ).toEqual({ Authorization: 'Bearer secret' });
  });

  it('throws Error2(config.invalid) when a configured bearer token env var is empty or missing', () => {
    expectConfigInvalid(() =>
      buildMcpHttpHeaders(
        { transport: 'http', url: 'https://x.example.com', bearerTokenEnvVar: 'MISSING' },
        () => undefined,
      ),
    );
    expect(() =>
      buildMcpHttpHeaders(
        { transport: 'http', url: 'https://x.example.com', bearerTokenEnvVar: 'MISSING' },
        () => undefined,
      ),
    ).toThrow(/"MISSING" is not set or is empty/);
    expectConfigInvalid(() =>
      buildMcpHttpHeaders(
        { transport: 'http', url: 'https://x.example.com', bearerTokenEnvVar: 'EMPTY' },
        () => '',
      ),
    );
  });

  it('merges bearer over the same Authorization key from static headers', () => {
    expect(
      buildMcpHttpHeaders(
        {
          transport: 'http',
          url: 'https://x.example.com',
          headers: { Authorization: 'Bearer stale', 'X-Trace': '1' },
          bearerTokenEnvVar: 'TOK',
        },
        () => 'fresh',
      ),
    ).toEqual({ Authorization: 'Bearer fresh', 'X-Trace': '1' });
  });

  it('strips case-variant authorization headers before injecting the bearer', () => {
    expect(
      buildMcpHttpHeaders(
        {
          transport: 'http',
          url: 'https://x.example.com',
          headers: { authorization: 'Bearer stale', AUTHORIZATION: 'Bearer older', 'X-Trace': '1' },
          bearerTokenEnvVar: 'TOK',
        },
        () => 'fresh',
      ),
    ).toEqual({ Authorization: 'Bearer fresh', 'X-Trace': '1' });
  });

  it('flags errors the SDK uses to signal auth loss or a dead push stream', () => {
    const unauthorized = new Error('Unauthorized');
    unauthorized.name = 'UnauthorizedError';
    expect(isUnauthorizedTransportError(unauthorized)).toBe(true);
    expect(
      isSseReconnectionExhaustedError(new Error('Maximum reconnection attempts (3) exceeded.')),
    ).toBe(true);
  });

  it('does not flag transient SDK errors as session evidence', () => {
    expect(isUnauthorizedTransportError(new Error('SSE stream disconnected: ECONNRESET'))).toBe(
      false,
    );
    expect(isSseReconnectionExhaustedError(new Error('fetch failed'))).toBe(false);
    expect(isSseReconnectionExhaustedError(new Error('Connection closed'))).toBe(false);
  });
});

describe('HttpMcpClient', () => {
  it('connects, lists tools, and round-trips a call over real HTTP', async () => {
    const server = await startEchoHttpMcpServer();
    cleanups.push(server.close);

    const client = new HttpMcpClient({ transport: 'http', url: server.url });
    try {
      await client.connect();
      const tools = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(['echo']);

      const result = await client.callTool('echo', { text: 'hello http' });
      expect(result.isError).toBe(false);
      expect(result.content).toEqual([{ type: 'text', text: 'hello http' }]);
    } finally {
      await client.close();
    }
  }, 15000);

  it('notifies after the server changes its tool list', async () => {
    const server = await startEchoHttpMcpServer();
    cleanups.push(server.close);

    const client = new HttpMcpClient({ transport: 'http', url: server.url });
    const listener = vi.fn();
    client.onToolsChanged(listener);
    try {
      await client.connect();
      const initialTools = await client.listTools();
      expect(initialTools.map((tool) => tool.name)).toEqual(['echo']);
      server.addTool({ name: 'added', description: 'Added later', reply: 'added' });
      await vi.waitFor(() => {
        expect(listener).toHaveBeenCalledTimes(1);
      });
      const tools = await client.listTools();
      expect(tools.map((tool) => tool.name)).toEqual(['echo', 'added']);
    } finally {
      await client.close();
    }
  }, 15000);

  it('reports weak session evidence when the SDK exhausts push-stream reconnects', async () => {
    const server = await startEchoHttpMcpServer();
    cleanups.push(server.close);

    const client = new HttpMcpClient({ transport: 'http', url: server.url });
    const evidences: Array<{ kind?: string; error?: string }> = [];
    client.onSessionEvidence((evidence) => {
      evidences.push({ kind: evidence.kind, error: evidence.reason.error?.message });
    });
    try {
      await client.connect();
      const internal = (client as unknown as {
        client: { onerror?: (error: Error) => void };
      }).client;
      internal.onerror?.(new Error('Maximum reconnection attempts (3) exceeded.'));
      await new Promise((r) => setTimeout(r, 25));
      expect(evidences).toHaveLength(1);
      expect(evidences[0]?.kind).toBe('weak');
      expect(evidences[0]?.error).toContain('Maximum reconnection attempts');
    } finally {
      await client.close();
    }
  }, 15000);

  it('ignores transient SDK errors that the transport recovers from', async () => {
    const server = await startEchoHttpMcpServer();
    cleanups.push(server.close);

    const client = new HttpMcpClient({ transport: 'http', url: server.url });
    const closes: number[] = [];
    client.onSessionEvidence(() => closes.push(Date.now()));
    try {
      await client.connect();
      const internal = (client as unknown as {
        client: { onerror?: (error: Error) => void };
      }).client;
      internal.onerror?.(new Error('SSE stream disconnected: ECONNRESET'));
      internal.onerror?.(new Error('fetch failed'));
      await new Promise((r) => setTimeout(r, 25));
      expect(closes).toEqual([]);
    } finally {
      await client.close();
    }
  }, 15000);

  it('forwards bearer token from envLookup', async () => {
    const server = await startEchoHttpMcpServer({ bearerToken: 'good-token' });
    cleanups.push(server.close);

    const client = new HttpMcpClient(
      {
        transport: 'http',
        url: server.url,
        bearerTokenEnvVar: 'EXAMPLE_TOKEN',
      },
      { envLookup: (name) => (name === 'EXAMPLE_TOKEN' ? 'good-token' : undefined) },
    );
    try {
      await client.connect();
      const tools = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(['echo']);
    } finally {
      await client.close();
    }
  }, 15000);

  it('ends a ping when its caller gives up or the connection is replaced, and keeps nothing of it', async () => {
    const arrived = [deferred(), deferred()];
    const release = deferred();
    let pings = 0;
    const server = await startEchoHttpMcpServer({
      name: 'http-ping',
      intercept: async (request) => {
        if (!request.rpcMethods.includes('ping')) return undefined;
        arrived[pings++]?.resolve();
        await release.promise;
        return undefined;
      },
    });
    const client = new ReplaceableHttpMcpClient({ transport: 'http', url: server.url });
    try {
      await client.connect();
      const caller = new AbortController();
      let abandoned: unknown = 'still waiting';
      void client.ping(caller.signal).catch((error: unknown) => {
        abandoned = error;
      });
      await arrived[0]!.promise;
      caller.abort();
      for (let turn = 0; turn < 8; turn++) await Promise.resolve();
      expect(abandoned).toBeInstanceOf(Error);

      const replaced = client.ping();
      await arrived[1]!.promise;
      await client.finishActiveCalls(5_000);
      await expect(replaced).rejects.toThrow();
      await expect(client.ping()).rejects.toThrow();
      expect(pings).toBe(2);
      expect((client as unknown as { maintenance: Set<unknown> }).maintenance.size).toBe(0);
    } finally {
      release.resolve();
      await client.close();
      await server.close();
    }
  }, 15000);
});
