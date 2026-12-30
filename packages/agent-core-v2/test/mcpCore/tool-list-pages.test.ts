import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { startFakeMcpHttpServer, type FakeMcpHttpServerOptions } from '@moonshot-ai/testkit/fixtures';
import { expect, onTestFinished, test, vi } from 'vitest';

import { createMcpTool } from '#/features/mcp/agent/tools/mcp';
import { HttpMcpClient } from '#/mcpCore/client-http';
import type { McpServerConfig } from '#/mcpCore/config-schema';
import { McpConnectionManager } from '#/mcpCore/connection-manager';

const tools = [{ name: 'search' }, { name: 'read' }, { name: 'write' }];

async function serve(options: Partial<FakeMcpHttpServerOptions> = {}) {
  const server = await startFakeMcpHttpServer({ tools, toolsPerPage: 1, ...options });
  onTestFinished(() => server.close());
  return server;
}

async function connect(config: McpServerConfig) {
  const manager = new McpConnectionManager();
  onTestFinished(() => manager.shutdown());
  await manager.connectAll({ docs: config });
  return { manager, names: () => manager.resolved('docs')?.tools.map((tool) => tool.name) };
}

function answerLists(answer: (cursor: string | undefined) => { result: unknown } | { error: unknown } | undefined): FakeMcpHttpServerOptions['intercept'] {
  return (request) => {
    if (!request.rpcMethods.includes('tools/list')) return undefined;
    const { id, params } = JSON.parse(request.body) as { id: number; params?: { cursor?: string } };
    const reply = answer(params?.cursor);
    return reply === undefined ? undefined : { status: 200, json: { jsonrpc: '2.0', id, ...reply } };
  };
}

test.for([
  ['http', 'streamable-http'],
  ['sse', 'sse'],
] as const)('offers the tools from every page over %s', async ([transport, served]) => {
  const { url } = await serve({ transport: served });
  const { manager, names } = await connect({ transport, url });

  expect(manager.get('docs')).toMatchObject({ status: 'connected', toolCount: 3 });
  expect(names()).toEqual(['search', 'read', 'write']);
});

test('reads every page again when the server announces a new tool', async () => {
  const server = await serve();
  const { names } = await connect({ transport: 'http', url: server.url });
  server.addTool({ name: 'delete' });
  await vi.waitFor(() => expect(names()).toEqual(['search', 'read', 'write', 'delete']));
});

test('reports a failure instead of offering part of the tools when a later page fails', async () => {
  const server = await serve({
    intercept: answerLists((cursor) => (cursor === undefined ? undefined : { error: { code: -32603, message: 'catalog unavailable' } })),
  });
  const { manager, names } = await connect({ transport: 'http', url: server.url });

  expect(manager.get('docs')).toMatchObject({ status: 'failed', error: expect.stringContaining('catalog unavailable') });
  expect(names()).toBeUndefined();
});

test.for([
  ['answers every cursor with the first page', 'next', 2],
  ['ends the list with an empty cursor', '', 1],
] as const)('offers each tool once when the server %s', async ([_server, nextCursor, lists]) => {
  const page = tools.map((tool) => ({ ...tool, inputSchema: { type: 'object' } }));
  const server = await serve({ intercept: answerLists(() => ({ result: { tools: page, nextCursor } })) });
  const { manager, names } = await connect({ transport: 'http', url: server.url });

  expect(manager.get('docs')?.status).toBe('connected');
  expect(names()).toEqual(['search', 'read', 'write']);
  expect(server.requests.filter((request) => request.rpcMethods.includes('tools/list'))).toHaveLength(lists);
});

test('gives each later page only what is left of the startup timeout', async () => {
  vi.useFakeTimers({ now: 0 });
  onTestFinished(() => void vi.useRealTimers());
  const list = vi.spyOn(Client.prototype, 'listTools');
  onTestFinished(() => list.mockRestore());
  for (const nextCursor of ['second', 'third', undefined]) {
    list.mockImplementationOnce(async () => {
      vi.setSystemTime(Date.now() + 12_000);
      return { tools: [], nextCursor };
    });
  }
  const client = new HttpMcpClient({ transport: 'http', url: 'https://example.test/mcp' }, { startupTimeoutMs: 30_000 });
  await client.listTools();

  expect(list.mock.calls.map(([page, options]) => [page?.cursor, options?.timeout])).toEqual([
    [undefined, 30_000],
    ['second', 18_000],
    ['third', 6_000],
  ]);
});

test('tells a tool that its server marks read-only from the others', async () => {
  const listed = [
    { name: 'read', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } },
    { name: 'write', inputSchema: { type: 'object' }, annotations: { readOnlyHint: false } },
    { name: 'plain', inputSchema: { type: 'object' } },
  ];
  const server = await serve({ intercept: answerLists(() => ({ result: { tools: listed } })) });
  const { manager } = await connect({ transport: 'http', url: server.url });
  const resolved = manager.resolved('docs')!;

  const prepared = resolved.tools.map((tool) =>
    createMcpTool(`mcp__docs__${tool.name}`, tool, resolved.client, {
      attachmentStore: undefined as never,
    }).prepare?.({ args: {} } as never),
  );
  expect(prepared).toEqual([
    {
      type: 'execute',
      prepared: {
        approvalRule: 'mcp__docs__read',
        readOnlyHint: true,
        isTrustedMcpReadOnly: expect.any(Function),
      },
    },
    {
      type: 'execute',
      prepared: {
        approvalRule: 'mcp__docs__write',
        isTrustedMcpReadOnly: expect.any(Function),
      },
    },
    {
      type: 'execute',
      prepared: {
        approvalRule: 'mcp__docs__plain',
        isTrustedMcpReadOnly: expect.any(Function),
      },
    },
  ]);
  expect(resolved.rawTools.map((tool) => Object.keys(tool))).toEqual([
    ['name', 'description', 'inputSchema', 'annotations'],
    ['name', 'description', 'inputSchema', 'annotations'],
    ['name', 'description', 'inputSchema'],
  ]);
});
