import { call, say, selectTools } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const BOOK = {
  name: 'book',
  description: 'Book a room by number or by name.',
  inputSchema: {
    $defs: { period: { type: 'object', properties: { day: { type: 'string' }, hours: { type: ['integer', 'null'] } }, required: ['day'] } },
    type: 'object',
    properties: { number: { type: 'integer' }, name: { type: 'string' }, period: { $ref: '#/$defs/period' }, floor: { enum: ['ground', 1, 2] } },
    oneOf: [{ required: ['number'] }, { required: ['name'] }],
  },
  reply: 'Room 12 is booked.',
};

scenario(
  'offers an MCP tool whose parameters use a union, a reference and mixed values to a Kimi model, which accepts and calls it',
  { mcp: { rooms: { tools: [BOOK] } }, config: { defaultPermissionMode: 'auto' } },
  async ({ product, model }) => {
    model.script(selectTools('mcp__rooms__book'), call('mcp__rooms__book', { number: 12, period: { day: 'Monday' } }), say('You have room 12 on Monday.'));

    await product.send('Book room 12 on Monday.');
    await product.waitIdle();
    await product.expectReply('You have room 12 on Monday.');

    const requests = model.requests('main');
    expect(requests.map((request) => request.state), '带这个工具的请求被模型服务接受').toEqual(['finished', 'finished', 'finished']);
    const offered = requests[1]?.view.loadedTools?.find(({ name }) => name === 'mcp__rooms__book')?.parameters as { properties?: Record<string, unknown> } | undefined;
    expect(Object.keys(offered?.properties ?? {}).toSorted(), '参数一个不少地交给模型').toEqual(['floor', 'name', 'number', 'period']);
    expect(requests[2]?.texts('tool').at(-1), '工具结果交回模型').toContain('Room 12 is booked.');
  },
);
