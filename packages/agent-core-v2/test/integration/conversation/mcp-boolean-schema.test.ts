import { startFakeMcpHttpServer } from '@moonshot-ai/testkit/fixtures';
import { call, say, selectTools } from '@moonshot-ai/testkit/model';
import { expect, test } from 'vitest';

import { McpConnectionManager } from '#/mcpCore/connection-manager';
import { mcpServices, openTestAgent, permissionModeServices, useTestkitModel } from '../../harness';

const getModel = useTestkitModel();

test('a tool whose parameter accepts any value works on a Kimi model', async ({ onTestFinished }) => {
  const server = await startFakeMcpHttpServer({
    tools: [
      {
        name: 'record',
        reply: 'recorded',
        inputSchema: {
          type: 'object',
          properties: {
            source: {
              oneOf: [
                { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
                { type: 'object', properties: { evidence: true }, required: ['evidence'] },
              ],
            },
          },
          required: ['source'],
        },
      },
    ],
  });
  onTestFinished(() => server.close());
  const manager = new McpConnectionManager();
  onTestFinished(() => manager.shutdown());
  const model = getModel();
  const agent = await openTestAgent({ model }, mcpServices({ manager }), permissionModeServices('yolo'));
  onTestFinished(() => agent.dispose());
  await manager.connectAll({ notes: { transport: 'http', url: server.url } });
  model.script(selectTools('mcp__notes__record'), call('mcp__notes__record', { source: { evidence: 'photo' } }, { id: 'record-1' }), say('Done.'));

  await agent.rpc.prompt({ input: [{ type: 'text', text: 'Record the photo.' }] });
  await agent.untilTurnEnd();

  expect(model.requests('main').map((request) => request.state)).toEqual(['finished', 'finished', 'finished']);
  expect(model.requests('main')[2]!.view.messages.filter((message) => message.role === 'tool').slice(1)).toMatchObject([
    { callId: 'record-1', text: expect.stringContaining('recorded') },
  ]);
});
