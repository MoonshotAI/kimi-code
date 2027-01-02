import { call, say } from '@moonshot-ai/testkit/model';

import { expect, MODEL_WITHOUT_TOOL_LOADING, scenario } from '../../support/scenario';

const SEARCH = { name: 'search', description: 'Search the docs.', inputSchema: { properties: { query: { type: 'string' } }, required: ['query'] }, reply: 'found 2 pages' };
const LOOKUP = { name: 'lookup', description: 'Look up one page of the docs.', inputSchema: { properties: { page: { type: 'string' } }, required: ['page'] }, reply: 'page found' };

scenario(
  'keeps the tool list and the prompt cache prefix, also after a restart, when an MCP server adds a tool in the middle of a session',
  { provider: MODEL_WITHOUT_TOOL_LOADING, mcp: { docs: { tools: [SEARCH] } }, config: { defaultPermissionMode: 'auto' } },
  async ({ product, model, mcp }) => {
    model.script(
      call('mcp__docs__search', { query: 'prompt cache' }),
      say('The docs server is connected and has two pages about it.'),
      say('The docs server has a new tool.'),
      say('The tools are unchanged.'),
    );
    await product.send('Is the docs server connected? Search it for the prompt cache.');
    await product.waitIdle();
    await product.expectReply('The docs server is connected and has two pages about it.');

    await mcp('docs').addTool(LOOKUP);
    await product.send('What changed on the docs server?');
    await product.waitIdle();
    await product.expectReply('The docs server has a new tool.');

    await product.restart();
    await product.send('And after the restart?');
    await product.waitIdle();
    await product.expectReply('The tools are unchanged.');

    const requests = model.requests('main');
    expect(requests, '前提：MCP 调用、加工具及重启共四次主通道请求').toHaveLength(4);
    expect(requests[0]?.tools, '加工具前，模型已能使用 MCP 搜索工具').toContain('mcp__docs__search');
    expect(requests[1]?.texts('tool').join('\n'), '前提：加工具前，模型已收到 MCP 搜索结果').toContain('found 2 pages');
    expect(requests.map((request) => request.tools), 'MCP 加工具及重启都不改原工具列表').toEqual(requests.map(() => requests[0]?.tools));
    const announced = requests.map((request) => request.remindersSinceReply.join('\n').includes('mcp__docs__lookup'));
    expect(announced[0], '添加前，没有提前向模型通告 lookup 工具').toBe(false);
    expect(announced.slice(1).filter(Boolean), '新增 lookup 工具只通告一次，重启后不重复').toHaveLength(1);
    const main = model.promptCache().filter((entry) => entry.role === 'main');
    expect(main.map((entry) => entry.baseline), 'MCP 加工具及重启后，主通道逐次接续缓存前缀').toEqual([undefined, ...main.slice(0, -1).map((entry) => entry.request)]);
    expect(main.every((entry) => entry.break === undefined), 'MCP 加工具及重启都没有打断提示词缓存').toBe(true);
  },
);
