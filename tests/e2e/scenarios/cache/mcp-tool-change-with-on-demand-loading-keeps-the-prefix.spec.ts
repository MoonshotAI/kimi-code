import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const SEARCH = { name: 'search', description: 'Search the docs.', inputSchema: { properties: { query: { type: 'string' } }, required: ['query'] }, reply: 'found 2 pages' };
const LOOKUP = { name: 'lookup', description: 'Look up one page of the docs.', inputSchema: { properties: { page: { type: 'string' } }, required: ['page'] }, reply: 'page found' };

scenario(
  'keeps the prompt cache prefix when a deferred MCP server adds a tool in the middle of a session with on-demand tool loading',
  { provider: { capabilities: ['tool_use', 'dynamically_loaded_tools'] }, mcp: { docs: { tools: [SEARCH], deferred: true } } },
  async ({ product, model, mcp }) => {
    model.script(say('The docs server is connected.'));
    await product.send('Is the docs server connected?');
    await product.waitIdle();
    await product.expectReply('The docs server is connected.');

    await mcp('docs').addTool(LOOKUP);
    model.script(say('The docs server can look up pages now.'), say('Yes, both tools are there.'));
    await product.send('What can the docs server do now?');
    await product.waitIdle();
    await product.expectReply('The docs server can look up pages now.');
    await product.send('Are both tools still there?');
    await product.waitIdle();
    await product.expectReply('Yes, both tools are there.');

    const requests = model.requests('main');
    expect(requests, '前提：按需加载服务加工具前后共三次主通道请求').toHaveLength(3);
    expect(requests[0]?.tools, '前提：模型可通过 select_tools 按需加载工具').toContain('select_tools');
    expect(requests.map((request) => request.tools), '按需加载的 MCP 服务加工具不改原工具列表').toEqual(requests.map(() => requests[0]?.tools));
    expect(requests[0]?.texts('user').join('\n'), '加工具前，模型已收到延迟加载搜索工具的介绍').toContain('mcp__docs__search');
    const announced = requests.map((request) => request.remindersSinceReply.join('\n').includes('mcp__docs__lookup'));
    expect(announced[0], '添加前，没有提前向模型通告 lookup 工具').toBe(false);
    expect(announced.slice(1).filter(Boolean), '按需加载服务新增 lookup 工具只通告一次').toHaveLength(1);
    const main = model.promptCache().filter((entry) => entry.role === 'main');
    expect(main.map((entry) => entry.baseline), '按需加载服务加工具后，主通道逐次接续缓存前缀').toEqual([undefined, main[0]?.request, main[1]?.request]);
    expect(main.every((entry) => entry.break === undefined), '按需加载的 MCP 服务加工具没有打断提示词缓存').toBe(true);
  },
);
