import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const FIRST = 'testkit-model';
const SECOND = 'Second Model';

scenario(
  'keeps the prompt cache prefix of the first model when the user switches to another model and back',
  { config: { models: { second: { provider: 'testkit', model: 'testkit-second-model', maxContextSize: 262_144, displayName: SECOND } } } },
  async ({ product, model }) => {
    model.script(say('Hello from the first model.'), say('Hello from the second model.'), say('Hello again from the first model.'));
    await product.send('Hello.');
    await product.waitIdle();
    await product.expectReply('Hello from the first model.');

    await product.switchModel(SECOND);
    await product.send('Who answers now?');
    await product.waitIdle();
    await product.expectReply('Hello from the second model.');

    await product.switchModel(FIRST);
    await product.send('And who answers now?');
    await product.waitIdle();
    await product.expectReply('Hello again from the first model.');

    const requests = model.requests('main');
    expect(requests.map((request) => request.view.model), '模型选择按原模型、另一模型、原模型的顺序生效').toEqual(['testkit-model', 'testkit-second-model', 'testkit-model']);
    expect(requests[2]?.texts('assistant'), '切回原模型后，保留两个模型先前的回答').toEqual(['Hello from the first model.', 'Hello from the second model.']);
    expect(requests.map((request) => request.view.system), '切换模型不改系统提示词').toEqual(requests.map(() => requests[0]?.view.system));
    expect(requests.map((request) => request.tools), '切换模型不改工具列表').toEqual(requests.map(() => requests[0]?.tools));

    const main = model.promptCache().filter((entry) => entry.role === 'main');
    expect(main.map((entry) => entry.model), '提示词缓存账本记录了先切模型再切回的顺序').toEqual(['testkit-model', 'testkit-second-model', 'testkit-model']);
    expect(main.map((entry) => entry.baseline), '另一模型独立起步，切回后接续原模型的前缀').toEqual([undefined, undefined, main[0]?.request]);
    expect(main.map((entry) => entry.break), '切到另一模型再切回都没有打断各自的提示词缓存').toEqual([undefined, undefined, undefined]);
    expect(main[2]?.reusedFrom, '切回原模型后，复用它首次请求的缓存').toBe(main[0]?.request);
    expect(main[2]?.reusedTokens, '切回原模型后，完整复用它首次请求的缓存前缀').toBeGreaterThanOrEqual(main[0]?.totalTokens ?? Number.POSITIVE_INFINITY);
  },
);
