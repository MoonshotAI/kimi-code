import { expect, test } from 'vitest';

import { HttpMcpClient } from '#/mcpCore/client-http';
import { probeMcpLiveness } from '#/mcpCore/client-shared';
import { McpConnectionManager } from '#/mcpCore/connection-manager';
import { startEchoHttpMcpServer } from './stubs';

function malformedReply(method: string, result: unknown) {
  return startEchoHttpMcpServer({
    intercept(request) {
      if (!request.rpcMethods.includes(method)) return;
      const { id } = JSON.parse(request.body) as { id: string | number };
      return { status: 200, json: { jsonrpc: '2.0', id, result } };
    },
  });
}

test('a malformed tool list fails discovery without scheduling a reconnect', async ({ onTestFinished }) => {
  const server = await malformedReply('tools/list', { tools: [{ name: 'echo', inputSchema: null }] });
  onTestFinished(() => server.close());
  const manager = new McpConnectionManager({ reconnectRetryEnabled: true });
  onTestFinished(() => manager.shutdown());

  await manager.connectAll({ notes: { transport: 'http', url: server.url } });

  expect(manager.get('notes')).toMatchObject({ status: 'failed', nextRetryAt: undefined });
});

test('a malformed ping reply still shows that the server is reachable', async ({ onTestFinished }) => {
  const server = await malformedReply('ping', { unexpected: true });
  onTestFinished(() => server.close());
  const client = new HttpMcpClient({ transport: 'http', url: server.url });
  onTestFinished(() => client.close());
  await client.connect();

  await expect(client.ping()).rejects.toThrow();
  await expect(probeMcpLiveness(client, new AbortController().signal)).resolves.toBe(true);
});

test('a server that does not know ping still counts as reachable', async ({ onTestFinished }) => {
  const server = await startEchoHttpMcpServer({
    intercept(request) {
      if (!request.rpcMethods.includes('ping')) return;
      const { id } = JSON.parse(request.body) as { id: string | number };
      return { status: 200, json: { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } } };
    },
  });
  onTestFinished(() => server.close());
  const client = new HttpMcpClient({ transport: 'http', url: server.url });
  onTestFinished(() => client.close());
  await client.connect();

  await expect(client.ping()).rejects.toThrow('Method not found');
  await expect(probeMcpLiveness(client, new AbortController().signal)).resolves.toBe(true);
});
