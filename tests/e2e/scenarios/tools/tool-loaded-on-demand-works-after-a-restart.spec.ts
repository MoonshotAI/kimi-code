import { call, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const TOOL = 'mcp__docs__lookup';
const LOOKUP = { name: 'lookup', description: 'Look up one page of the docs.', inputSchema: { type: 'object', properties: { page: { type: 'string' } }, required: ['page'] }, reply: 'Ships leave from pier 9.' };
const OTHER = { name: 'archive', description: 'Archive one page of the docs.', inputSchema: { type: 'object', properties: { page: { type: 'string' } }, required: ['page'] }, reply: 'archived' };

scenario(
  'loads one of the tools of a connected server when it needs it, uses it, and can still use it after a restart',
  {
    provider: { capabilities: ['tool_use', 'dynamically_loaded_tools'] },
    config: { defaultPermissionMode: 'auto' },
    mcp: { docs: { tools: [LOOKUP, OTHER], deferred: true } },
  },
  async ({ product, model }) => {
    model.script(
      call('select_tools', { names: [TOOL] }),
      call(TOOL, { page: 'harbour' }, { invalid: true }),
      say('Go to the ninth pier.'),
      call(TOOL, { page: 'tickets' }, { invalid: true }),
      say('Tickets are sold there too.'),
    );

    await product.send('Where do the ships leave?');
    await product.waitIdle();
    await product.expectReply('Go to the ninth pier.');
    await product.restart();
    await product.send('Where do I buy tickets?');
    await product.waitIdle();
    await product.expectReply('Tickets are sold there too.');

    const requests = model.requests('main');
    expect(requests.map((request) => request.state), '加载、调用和重启后的请求都被模型服务接受').toEqual(Array.from({ length: 5 }, () => 'finished'));
    expect(requests.map((request) => request.tools.includes(TOOL)), '工具说明随消息加进来，不改固定的工具列表').toEqual([false, false, false, false, false]);
    expect(requests[0]?.rawBody, '前提：一开始没有这个工具的用法').not.toContain(LOOKUP.description);
    expect(requests.slice(1).map((request) => request.rawBody.includes(LOOKUP.description)), '加载后每次请求都带着它的用法，重启后也在').toEqual([true, true, true, true]);
    expect(requests.map((request) => request.rawBody.includes(OTHER.description)), '没点名的工具不加载').toEqual([false, false, false, false, false]);
    expect(requests[2]?.texts('tool').at(-1), '第一次调用的结果交给模型').toContain(LOOKUP.reply);
    expect(requests[4]?.texts('tool').filter((text) => text.includes(LOOKUP.reply)), '重启后不用再加载，直接调用也成功').toHaveLength(2);
  },
);
