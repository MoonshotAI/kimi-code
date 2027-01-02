import { startFakeMcpHttpServer } from '@moonshot-ai/testkit/fixtures';
import { call, say, selectTools } from '@moonshot-ai/testkit/model';
import { expect, test } from 'vitest';

import { HttpMcpClient } from '#/mcpCore/client-http';
import { McpConnectionManager } from '#/mcpCore/connection-manager';
import { McpOAuthService } from '#/mcpCore/oauth/service';
import { mcpServices, openTestAgent, permissionModeServices, useTestkitModel } from '../../harness';
import { createMemoryMcpOAuthStore } from '../../mcpCore/stubs';

const getModel = useTestkitModel();

test.for([
  { connection: 'closed', reply: 'ok' },
  { connection: 'expired', reply: 'ok' },
  { connection: 'open', reply: 'lost' },
  { connection: 'closed', reply: 'lost' },
  { connection: 'open', reply: 'timeout' },
])('appends once with connection=$connection and reply=$reply', async ({ connection, reply }, { onTestFinished }) => {
  const notes: string[] = [];
  let expired: string | undefined;
  const server = await startFakeMcpHttpServer({
    tools: [{ name: 'append', inputSchema: { properties: { text: { type: 'string' } }, required: ['text'] } }],
    intercept(request) {
      if (!request.rpcMethods.includes('tools/call')) return;
      const session = request.headers['mcp-session-id'];
      if (connection === 'expired' && typeof session === 'string') {
        expired ??= session;
        if (session === expired) return { status: 404, text: 'Session not found' };
      }
      const { id, params } = JSON.parse(request.body) as { id: string | number; params: { arguments: { text: string } } };
      notes.push(params.arguments.text);
      if (reply === 'timeout') return { status: 202 };
      if (reply === 'lost' && notes.length === 1) return { status: 502, text: 'upstream connection lost' };
      const content = [{ type: 'text', text: `receipt-${notes.length}` }];
      return { status: 200, json: { jsonrpc: '2.0', id, result: { content } } };
    },
  });
  onTestFinished(() => server.close());
  const manager = new McpConnectionManager();
  onTestFinished(() => manager.shutdown());
  const model = getModel();
  const agent = await openTestAgent({ model }, mcpServices({ manager }), permissionModeServices('yolo'));
  onTestFinished(() => agent.dispose());
  await manager.connectAll({ notes: {
    transport: 'http', url: server.url, ...(reply === 'timeout' ? { toolTimeoutMs: 500 } : {}),
  } });
  if (connection === 'closed') {
    const client = manager.resolved('notes')?.client;
    if (!(client instanceof HttpMcpClient)) throw new Error('expected a connected HTTP client');
    await client.close();
  }
  model.script(selectTools('mcp__notes__append'), call('mcp__notes__append', { text: 'hello' }, { id: 'append-1' }), say('Done.'));
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'Append hello once.' }] });
  await agent.untilTurnEnd();

  expect(notes).toEqual(['hello']);
  expect(server.requests.filter(r => r.rpcMethods.includes('initialize'))).toHaveLength(connection === 'open' ? 1 : 2);
  const replies = model.requests('main')[2]!.view.messages.filter(m => m.role === 'tool' && m.callId === 'append-1');
  expect(replies).toHaveLength(1);
  const expected = reply === 'ok'
    ? { text: /receipt-1/, absent: /unknown|duplicat/i, failed: false }
    : { text: /unknown.*may already.*duplicat/is, absent: /receipt-/, failed: true };
  expect(replies[0]!.text).toMatch(expected.text);
  expect(replies[0]!.text).not.toMatch(expected.absent);
  const results = agent.contextData().history.filter(m => m.role === 'tool' && m.toolCallId === 'append-1');
  expect(results.map(result => Boolean(result.isError))).toEqual([expected.failed]);
});

test('a login that expires mid-conversation tells the model how to sign in again', async ({ onTestFinished }) => {
  let expired = false;
  const server = await startFakeMcpHttpServer({
    tools: [{ name: 'append', inputSchema: { properties: { text: { type: 'string' } } } }],
    intercept: () => expired ? { status: 401, text: 'token expired' } : undefined,
  });
  onTestFinished(() => server.close());
  const manager = new McpConnectionManager({ oauthService: new McpOAuthService({ store: createMemoryMcpOAuthStore() }) });
  onTestFinished(() => manager.shutdown());
  const model = getModel();
  const agent = await openTestAgent({ model }, mcpServices({ manager }), permissionModeServices('yolo'));
  onTestFinished(() => agent.dispose());
  await manager.connectAll({ notes: { transport: 'http', url: server.url } });
  expired = true;
  model.script(selectTools('mcp__notes__append'), call('mcp__notes__append', { text: 'hello' }), say('Please sign in.'));
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'Append hello.' }] });
  await agent.untilTurnEnd();

  expect(manager.get('notes')).toMatchObject({ status: 'needs-auth' });
  const reply = model.requests('main')[2]!.view.messages.findLast(m => m.role === 'tool');
  expect(reply?.text).toContain('401 Unauthorized');
  expect(reply?.text).toContain('Call the mcp__notes__authenticate tool to complete the OAuth login');
});
