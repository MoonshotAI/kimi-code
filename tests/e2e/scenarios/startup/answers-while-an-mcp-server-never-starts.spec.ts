import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const SEARCH = { name: 'search', description: 'Search the docs.', inputSchema: { properties: { query: { type: 'string' } }, required: ['query'] }, reply: 'found 2 pages' };

scenario(
  'starts, answers the first message and quits while an MCP server it was told to connect to never finishes starting',
  { mcp: { docs: { tools: [SEARCH], neverReady: true } }, config: { extra: { mcp: { startup_timeout_ms: 600_000 } } } },
  async ({ product, model, mcp }) => {
    model.script(say('Answered without the docs server.'));

    await product.send('Are you there?');
    await product.waitIdle();
    await product.expectReply('Answered without the docs server.');
    expect(model.requests('main').map((request) => request.userTextsSinceReply), 'MCP 启动卡住时首条问题仍正常发给模型').toEqual([['Are you there?']]);
    await expect.poll(() => mcp('docs').unansweredInitializes(), { message: '产品确实连接了尚未答复初始化的 MCP 服务' }).toBeGreaterThan(0);
  },
);
