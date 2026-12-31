import { call, say, selectTools } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const SEARCH = { name: 'search', description: 'Search the docs.', inputSchema: { properties: { query: { type: 'string' } }, required: ['query'] }, reply: 'found 2 pages' };

scenario(
  'keeps the tool list and the prompt cache prefix when the editor passes the same MCP server again as it reopens the session',
  {
    onlyOn: ['acp'],
    reason: 'Only an ACP editor passes MCP servers when it opens or reopens a session.',
    mcp: { docs: { tools: [SEARCH], from: 'editor' } },
    config: { defaultPermissionMode: 'auto' },
  },
  async ({ product, model }) => {
    model.script(say('The docs server is connected.'), selectTools('mcp__docs__search'), call('mcp__docs__search', { query: 'prompt cache' }), say('The docs have two pages about it.'));
    await product.send('Is the docs server connected?');
    await product.waitIdle();
    await product.expectReply('The docs server is connected.');

    await product.restart();
    await product.send('Search the docs for the prompt cache.');
    await product.waitIdle();
    await product.expectReply('The docs have two pages about it.');

    const requests = model.requests('main');
    expect(requests, '前提：重开会话、加载工具并搜索共四次主通道请求').toHaveLength(4);
    expect(requests[0]?.remindersSinceReply.join('\n'), '重开前，模型已知道可以加载编辑器提供的 MCP 搜索工具').toContain('mcp__docs__search');
    expect(requests.map((request) => request.tools), '编辑器重传相同 MCP 服务不改工具列表').toEqual(requests.map(() => requests[0]?.tools));
    expect(requests[3]?.texts('tool').at(-1), '重开后，模型收到 MCP 搜索找到两页的结果').toContain('found 2 pages');
    const main = model.promptCache().filter((entry) => entry.role === 'main');
    expect(main.map((entry) => entry.baseline), '重开并搜索后，主通道逐次接续缓存前缀').toEqual([undefined, ...main.slice(0, -1).map((entry) => entry.request)]);
    expect(main.every((entry) => entry.break === undefined), '编辑器重传相同 MCP 服务没有打断提示词缓存').toBe(true);
  },
);
