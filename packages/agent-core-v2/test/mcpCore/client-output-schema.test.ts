import { expect, test, type TestContext } from 'vitest';

import { HttpMcpClient } from '#/mcpCore/client-http';
import { startEchoHttpMcpServer } from './stubs';

const ROWS_SCHEMA = {
  type: 'object',
  properties: { total: { type: 'integer' } },
  required: ['total'],
};

async function clientOf(
  { onTestFinished }: TestContext,
  outputSchema: unknown,
  result: unknown,
): Promise<HttpMcpClient> {
  const server = await startEchoHttpMcpServer({
    intercept(request) {
      const lists = request.rpcMethods.includes('tools/list');
      if (!lists && !request.rpcMethods.includes('tools/call')) return;
      const { id } = JSON.parse(request.body) as { id: string | number };
      const tools = [{ name: 'count', inputSchema: { type: 'object' }, outputSchema }];
      return { status: 200, json: { jsonrpc: '2.0', id, result: lists ? { tools } : result } };
    },
  });
  onTestFinished(() => server.close());
  const client = new HttpMcpClient({ transport: 'http', url: server.url });
  onTestFinished(() => client.close());
  await client.connect();
  return client;
}

test('a structured result that matches the output schema of its tool is returned', async (context) => {
  const client = await clientOf(context, ROWS_SCHEMA, { content: [], structuredContent: { total: 2 } });
  await client.listTools();

  await expect(client.callTool('count', {})).resolves.toMatchObject({ structuredContent: { total: 2 } });
  await expect(client.callTool('count', {})).resolves.toMatchObject({ structuredContent: { total: 2 } });
});

test('a structured result that does not match the output schema of its tool is rejected', async (context) => {
  const client = await clientOf(context, ROWS_SCHEMA, { content: [], structuredContent: { total: 'two' } });
  await client.listTools();

  await expect(client.callTool('count', {})).rejects.toThrow(/does not match the tool's output schema/);
});

test('a result without structured content is rejected for a tool that has an output schema', async (context) => {
  const client = await clientOf(context, ROWS_SCHEMA, { content: [{ type: 'text', text: '2' }] });
  await client.listTools();

  await expect(client.callTool('count', {})).rejects.toThrow(/did not return structured content/);
});

test('a tool whose output schema cannot be compiled is still listed and still returns its result', async (context) => {
  const client = await clientOf(
    context,
    { type: 'object', properties: { total: { $ref: '#/definitions/missing' } } },
    { content: [{ type: 'text', text: '2' }], structuredContent: { total: 2 } },
  );

  await expect(client.listTools()).resolves.toMatchObject([{ name: 'count' }]);
  await expect(client.callTool('count', {})).resolves.toMatchObject({ structuredContent: { total: 2 } });
});
