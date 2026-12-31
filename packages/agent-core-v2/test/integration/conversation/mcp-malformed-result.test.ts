import { startFakeMcpHttpServer } from '@moonshot-ai/testkit/fixtures';
import { call, say, selectTools } from '@moonshot-ai/testkit/model';
import { expect, test } from 'vitest';

import { McpConnectionManager } from '#/mcpCore/connection-manager';
import { mcpServices, openTestAgent, permissionModeServices, useTestkitModel } from '../../harness';

const getModel = useTestkitModel();

test('reports a malformed MCP reply without writing the same note again', async ({ onTestFinished }) => {
  const notes: string[] = [];
  const server = await startFakeMcpHttpServer({
    tools: [{
      name: 'append',
      inputSchema: { properties: { text: { type: 'string' } }, required: ['text'] },
    }],
    intercept(request) {
      if (!request.rpcMethods.includes('tools/call')) return;
      const { id, params } = JSON.parse(request.body) as { id: string | number; params: { arguments: { text: string } } };
      notes.push(params.arguments.text);
      const content = notes.length === 1 ? [{ text: 'missing type' }] : [{ type: 'text', text: 'saved' }];
      return { status: 200, json: { jsonrpc: '2.0', id, result: { content } } };
    },
  });
  onTestFinished(() => server.close());
  const manager = new McpConnectionManager();
  onTestFinished(() => manager.shutdown());
  const model = getModel();
  const agent = await openTestAgent({ model }, mcpServices({ manager }), permissionModeServices('yolo'));
  onTestFinished(() => agent.dispose());
  await manager.connectAll({ notes: { transport: 'http', url: server.url } });

  model.script(selectTools('mcp__notes__append'), call('mcp__notes__append', { text: 'hello' }, { id: 'append-1' }), say('Received the result.'));
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'Append hello once.' }] });
  await agent.untilTurnEnd();

  expect(notes).toEqual(['hello']);
  expect(server.requests.filter(request => request.rpcMethods.includes('initialize'))).toHaveLength(1);
  expect(agent.contextData().history.filter(message => message.role === 'tool').slice(1)).toMatchObject([
    { toolCallId: 'append-1', isError: true },
  ]);
  expect(model.requests('main')[2]!.view.messages.filter(message => message.role === 'tool').slice(1)).toMatchObject([
    { callId: 'append-1', text: expect.not.stringContaining('saved') },
  ]);
});
