import { startFakeMcpHttpServer } from '@moonshot-ai/testkit/fixtures';
import { call, say, selectTools } from '@moonshot-ai/testkit/model';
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
  model.script(selectTools('mcp__docs__write'), call('mcp__docs__write', {}, { id: 'write-1' }), say('Done.'));
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'Save this to the wiki.' }] });
  await agent.untilTurnEnd();

  const [first, , last] = model.requests('main');
  // A Kimi model gets the names of these tools first and loads the ones it needs.
  const offered = /<tools_added>\n([^]*?)\n<\/tools_added>/.exec(first!.texts('user').join('\n'))?.[1]?.split('\n');
  expect(offered).toEqual(expect.arrayContaining(['mcp__docs__search', 'mcp__docs__read', 'mcp__docs__write']));
  expect(last!.view.messages.filter((message) => message.role === 'tool').slice(1)).toMatchObject([
    { callId: 'write-1', text: expect.stringContaining('saved to the wiki') },
  ]);
});
