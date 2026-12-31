import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const SEARCH = { name: 'search', description: 'Search the docs.', inputSchema: { properties: { query: { type: 'string' } }, required: ['query'] }, reply: 'found 2 pages' };

scenario(
  'offers the tools of a slow-starting MCP server from the first request when the config file waits long enough for it, also after a restart',
  { mcp: { docs: { tools: [SEARCH], startupDelayMs: 3000 } }, config: { extra: { mcp: { startup_wait_ms: 10_000 } } } },
  async ({ product, model }) => {
    model.script(say('The docs server can search.'), say('It can still search after the restart.'));

    await product.send('What can the docs server do?');
    await product.waitIdle();
    await product.expectReply('The docs server can search.');

    await product.restart();
    await product.send('And after the restart?');
    await product.waitIdle();
    await product.expectReply('It can still search after the restart.');

    const requests = model.requests('main');
    expect(requests, '重启前后各发送一次模型请求').toHaveLength(2);
    expect(requests[0]?.remindersSinceReply.join('\n'), '首次请求就告诉模型慢启动的 MCP 服务有哪些工具可加载').toContain('mcp__docs__search');
    expect(requests[1]?.texts('user').join('\n'), '重启后的首次请求仍告诉模型这些工具').toContain('mcp__docs__search');
  },
);
