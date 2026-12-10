import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const EFFORT_CHANGED = 'the user changed the thinking effort, which is part of the model settings';

scenario(
  'breaks the prompt cache only in the model settings, and continues from there, when the user changes the thinking effort',
  {
    config: {
      models: {
        testkit: {
          provider: 'testkit',
          model: 'testkit-model',
          maxContextSize: 262_144,
          capabilities: ['thinking'],
          extra: { support_efforts: ['low', 'high'], default_effort: 'low' },
        },
      },
    },
  },
  async ({ product, model }) => {
    model.script(say('Thought a little.'), say('Thought hard.'), say('Still thinking hard.'));
    await product.send('Think a little about the plan.');
    await product.waitIdle();
    await product.expectReply('Thought a little.');

    await product.setThinkingEffort('high');
    model.expectCacheBreak(EFFORT_CHANGED, { at: 'header' });
    await product.send('Now think hard about it.');
    await product.waitIdle();
    await product.expectReply('Thought hard.');

    await product.send('Keep going.');
    await product.waitIdle();
    await product.expectReply('Still thinking hard.');

    const requests = model.requests('main');
    expect(requests, '前提：调整思考强度前后共三次主通道请求').toHaveLength(3);
    expect(requests.map((request) => request.body), '思考强度从低调到高，后续请求继续保持高强度').toMatchObject([
      { thinking: { type: 'enabled', effort: 'low' } },
      { thinking: { type: 'enabled', effort: 'high' } },
      { thinking: { type: 'enabled', effort: 'high' } },
    ]);
    expect(requests.map((request) => request.view.model), '调整思考强度没有切换模型').toEqual(['testkit-model', 'testkit-model', 'testkit-model']);
    expect(requests.map((request) => request.view.system), '调整思考强度不改系统提示词').toEqual(requests.map(() => requests[0]?.view.system));
    expect(requests.map((request) => request.tools), '调整思考强度不改工具列表').toEqual(requests.map(() => requests[0]?.tools));
    const before = requests[0]?.view.messages ?? [];
    expect(requests[1]?.view.messages.slice(0, before.length), '调整思考强度后，原有消息前缀保持原样').toEqual(before);
    expect(requests[1]?.texts('assistant'), '调整思考强度后，模型仍收到上一轮回答').toEqual(['Thought a little.']);

    const main = model.promptCache().filter((entry) => entry.role === 'main');
    expect(main.map((entry) => entry.baseline), '调整强度前后，主通道始终以前一请求为缓存基线').toEqual([undefined, main[0]?.request, main[1]?.request]);
    expect(main.map((entry) => entry.break?.part), '只在调整思考强度的首个请求头部打断缓存').toEqual([undefined, 'header', undefined]);
    expect(main[1]?.break?.region, '思考强度变化的缓存断点位于模型参数区域').toBe('params');
    expect(main[1]?.explanation, '提示词缓存账本将断点归因为用户调整思考强度').toBe(EFFORT_CHANGED);
    expect(main[2]?.reusedTokens, '后续请求完整复用调整思考强度后的缓存前缀').toBeGreaterThanOrEqual(main[1]?.totalTokens ?? Number.POSITIVE_INFINITY);
  },
);
