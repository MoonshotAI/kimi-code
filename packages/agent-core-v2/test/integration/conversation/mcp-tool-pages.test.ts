import { startFakeMcpHttpServer } from '@moonshot-ai/testkit/fixtures';
import { call, say } from '@moonshot-ai/testkit/model';
import { expect, test } from 'vitest';

import { McpConnectionManager } from '#/mcpCore/connection-manager';
import { mcpServices, openTestAgent, permissionModeServices, useTestkitModel } from '../../harness';

const getModel = useTestkitModel();

test('the model can use a tool from the last page of the tool list', async ({ onTestFinished }) => {
  const server = await startFakeMcpHttpServer({
    tools: [{ name: 'search' }, { name: 'read' }, { name: 'write', reply: 'saved to the wiki' }],
    toolsPerPage: 1,
  });
  onTestFinished(() => server.close());
  const manager = new McpConnectionManager();
  onTestFinished(() => manager.shutdown());
  const model = getModel();
  const agent = await openTestAgent({ model }, mcpServices({ manager }), permissionModeServices('yolo'));
  onTestFinished(() => agent.dispose());
  await manager.connectAll({ docs: { transport: 'http', url: server.url } });
  model.script(call('mcp__docs__write', {}, { id: 'write-1' }), say('Done.'));
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'Save this to the wiki.' }] });
  await agent.untilTurnEnd();

  const [first, second] = model.requests('main');
  expect(first!.view.tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(['mcp__docs__search', 'mcp__docs__read', 'mcp__docs__write']));
  expect(second!.view.messages.filter((message) => message.role === 'tool')).toMatchObject([
    { callId: 'write-1', text: expect.stringContaining('saved to the wiki') },
  ]);
});
