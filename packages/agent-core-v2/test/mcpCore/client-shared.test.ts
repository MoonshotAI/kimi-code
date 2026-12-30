import { expect, test } from 'vitest';

import { HttpMcpClient } from '#/mcpCore/client-http';
import { probeMcpLiveness } from '#/mcpCore/client-shared';
import { McpConnectionManager } from '#/mcpCore/connection-manager';
import { startEchoHttpMcpServer } from './stubs';

function serverReplying(method: string, result: unknown) {
  return startEchoHttpMcpServer({
    intercept(request) {
      if (!request.rpcMethods.includes(method)) return;
      const { id } = JSON.parse(request.body) as { id: string | number };
      return { status: 200, json: { jsonrpc: '2.0', id, result } };
    },
  });
}

test('a malformed tool list fails discovery without scheduling a reconnect', async ({ onTestFinished }) => {
  const server = await serverReplying('tools/list', { tools: [{ name: 'echo', inputSchema: null }] });
  onTestFinished(() => server.close());
  const manager = new McpConnectionManager({ reconnectRetryEnabled: true });
  onTestFinished(() => manager.shutdown());

  await manager.connectAll({ notes: { transport: 'http', url: server.url } });

  expect(manager.get('notes')).toMatchObject({ status: 'failed', nextRetryAt: undefined });
});

test('a malformed ping reply still shows that the server is reachable', async ({ onTestFinished }) => {
  const server = await serverReplying('ping', { unexpected: true });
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

const CONTENT_BLOCKS = [
  { type: 'text', text: 'note' },
  { type: 'image', data: 'AAAA', mimeType: 'image/png' },
  { type: 'audio', data: 'AAAA', mimeType: 'audio/wav' },
  { type: 'resource_link', uri: 'file:///a.md', name: 'a.md' },
  { type: 'resource', resource: { uri: 'file:///a.md', text: 'note' } },
];

test.for([
  '2025-01-12T15:00Z',
  '2025-01-12T15:00+08:00',
  '2025-01-12T15:00:58Z',
  '2025-01-12T15:00:58.123+08:00',
])('a tool result keeps content last modified at %s', async (lastModified, { onTestFinished }) => {
  const content = CONTENT_BLOCKS.map((block) => ({ ...block, annotations: { priority: 0.5, lastModified } }));
  const server = await serverReplying('tools/call', { content });
  onTestFinished(() => server.close());
  const client = new HttpMcpClient({ transport: 'http', url: server.url });
  onTestFinished(() => client.close());
  await client.connect();

  await expect(client.callTool('echo', {})).resolves.toMatchObject({ content, isError: false });
});

test('a tool result with a lastModified that is no timestamp is still rejected', async ({ onTestFinished }) => {
  const server = await serverReplying('tools/call', {
    content: [{ type: 'text', text: 'note', annotations: { lastModified: 'yesterday' } }],
  });
  onTestFinished(() => server.close());
  const client = new HttpMcpClient({ transport: 'http', url: server.url });
  onTestFinished(() => client.close());
  await client.connect();

  await expect(client.callTool('echo', {})).rejects.toThrow('lastModified');
});
