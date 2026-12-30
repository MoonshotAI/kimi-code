import { say } from '@moonshot-ai/testkit/model';

import { DEFAULT_MODEL, expect, modelConfig, OTHER_KIMI_MODEL, scenario } from '../../support/scenario';

function thinkingOf(body: unknown): unknown {
  return typeof body === 'object' && body !== null && 'thinking' in body ? body.thinking : undefined;
}

scenario(
  'answers the next message with the model and the thinking level the user switched to',
  {
    config: {
      models: { other: modelConfig(OTHER_KIMI_MODEL) },
    },
  },
  async ({ product, model }) => {
    model.script(say('From the default model.'), say('From the other model, thinking a little.'));

    await product.send('Answer with the default model.');
    await product.waitIdle();
    await product.switchModel(OTHER_KIMI_MODEL.modelName);
    await product.setThinkingEffort('low');
    await product.send('Answer with the other model.');
    await product.waitIdle();

    await product.expectReply('From the other model, thinking a little.');
    const [first, second] = model.requests('main');
    expect(first?.view.model, '前提：切换前请求使用默认模型').toBe(DEFAULT_MODEL.modelName);
    expect(second?.view.model, '切换后下一次请求使用所选模型').toBe(OTHER_KIMI_MODEL.modelName);
    expect(thinkingOf(first?.body), '前提：切换前的请求使用默认的 high 强度').toMatchObject({ type: 'enabled', effort: 'high' });
    expect(thinkingOf(second?.body), '切换后请求使用用户选的 low 强度').toMatchObject({ type: 'enabled', effort: 'low' });
  },
);
