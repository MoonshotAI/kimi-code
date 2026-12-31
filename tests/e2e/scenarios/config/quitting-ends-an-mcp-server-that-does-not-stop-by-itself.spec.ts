import { call, say, selectTools } from '@moonshot-ai/testkit/model';

import { expect, scenario, TIMEOUTS } from '../../support/scenario';

const PING = { name: 'ping', description: 'Check the local tool server.', inputSchema: { properties: {}, required: [] }, reply: 'pong from the local tool server' };

scenario(
  'ends an MCP server that keeps running after its input closes when the user quits, and starts it again the next time',
  {
    mcp: { local: { transport: 'stdio', outlivesItsInput: true, tools: [PING] } },
    config: { defaultPermissionMode: 'auto', extra: { mcp: { startup_wait_ms: TIMEOUTS.server / 2 } } },
  },
  async ({ product, model }) => {
    model.script(
      selectTools('mcp__local__ping'),
      call('mcp__local__ping', {}),
      say('The local tool server answered.'),
      call('mcp__local__ping', {}),
      say('It answered after the restart too.'),
    );

    await product.send('Ping the local tool server.');
    await product.waitIdle();
    await product.expectReply('The local tool server answered.');

    await product.restart();
    await product.send('Ping it again.');
    await product.waitIdle();
    await product.expectReply('It answered after the restart too.');

    const answers = model.requests('main').at(-1)!.texts('tool').filter((text) => text.includes('pong from the local tool server'));
    expect(answers, '重开前后各调用一次 MCP 工具，两次都拿到它的回答').toHaveLength(2);
  },
);
