import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

function thinkingOf(body: unknown): unknown {
  return typeof body === 'object' && body !== null && 'thinking' in body ? body.thinking : undefined;
}

scenario(
  'answers the next message with the model and the thinking level the user switched to',
  {
    config: {
      models: { large: { provider: 'testkit', model: 'testkit-large', maxContextSize: 262_144, capabilities: ['thinking'], extra: { support_efforts: ['low', 'medium', 'high'] } } },
    },
  },
  async ({ product, model }) => {
    model.script(say('From the default model.'), say('From the large model, thinking a little.'));

    await product.send('Answer with the default model.');
    await product.waitIdle();
    await product.switchModel('testkit-large');
    await product.setThinkingEffort('low');
    await product.send('Answer with the large model.');
    await product.waitIdle();

    await product.expectReply('From the large model, thinking a little.');
    const [first, second] = model.requests('main');
    expect(first?.view.model, '前提：切换前请求使用默认模型').toBe('testkit-model');
    expect(second?.view.model, '切换后下一次请求使用所选模型').toBe('testkit-large');
    expect(thinkingOf(first?.body), '前提：切换前的请求关闭思考').toEqual({ type: 'disabled' });
    expect(thinkingOf(second?.body), '切换后请求开启思考并使用 low 强度').toMatchObject({ type: 'enabled', effort: 'low' });
  },
);
