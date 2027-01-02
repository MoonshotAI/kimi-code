import { call, say, selectTools } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const SEARCH = { name: 'search', description: 'Search the docs.', inputSchema: { properties: { query: { type: 'string' } }, required: ['query'] }, reply: 'found 2 pages' };

scenario(
  'keeps the tool list and the prompt cache prefix when an MCP server drops its connections and the product connects again',
  { mcp: { docs: { tools: [SEARCH] } }, config: { defaultPermissionMode: 'auto' } },
  async ({ product, model, mcp }) => {
    model.script(say('The docs server is connected.'), selectTools('mcp__docs__search'), call('mcp__docs__search', { query: 'prompt cache' }), say('The docs have two pages about it.'));
    await product.send('Is the docs server connected?');
    await product.waitIdle();
    await product.expectReply('The docs server is connected.');

    await mcp('docs').disconnect();
    await product.send('Search the docs for the prompt cache.');
    await product.waitIdle();
    await product.expectReply('The docs have two pages about it.');

    const requests = model.requests('main');
    expect(requests, '前提：断线重连、加载工具并搜索共四次主通道请求').toHaveLength(4);
    expect(requests[0]?.remindersSinceReply.join('\n'), '断线前，模型已知道可以加载 MCP 搜索工具').toContain('mcp__docs__search');
    expect(requests.map((request) => request.tools), 'MCP 服务断线重连不改工具列表').toEqual(requests.map(() => requests[0]?.tools));
    expect(requests[3]?.texts('tool').at(-1), '重连后，模型收到 MCP 搜索找到两页的结果').toContain('found 2 pages');
    const main = model.promptCache().filter((entry) => entry.role === 'main');
    expect(main.map((entry) => entry.baseline), 'MCP 重连后，主通道逐次接续缓存前缀').toEqual([undefined, ...main.slice(0, -1).map((entry) => entry.request)]);
    expect(main.every((entry) => entry.break === undefined), 'MCP 服务断线重连没有打断提示词缓存').toBe(true);
  },
);
