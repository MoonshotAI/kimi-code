import { say } from '@moonshot-ai/testkit/model';

import { DEFAULT_MODEL, expect, scenario } from '../../support/scenario';

const SPARE = 'Spare Model';

scenario(
  'removes a provider set up with an API key when the user logs out of it, and the session carries on with another model',
  {
    onlyOn: ['tui'],
    reason: 'Only the terminal UI logs out of an API key provider with /logout; the windows delete it in Settings, and ACP has no request that removes one.',
  },
  async ({ product, model, configure }) => {
    const spare = { provider: 'spare', model: 'spare-model', maxContextSize: 262_144, displayName: SPARE };
    await configure((config) => ({
      ...config,
      providers: { ...config.providers, spare: { type: 'kimi', baseUrl: model.baseUrl, apiKey: 'sk-spare' } },
      models: { ...config.models, spare },
    }));
    await product.restart();
    model.script(say('The spare provider answers.'), say('The first provider carries on.'), say('Still the first provider.'));

    await product.switchModelForSession(SPARE);
    await product.send('Who answers?');
    await product.waitIdle();
    await product.expectReply('The spare provider answers.');
    await product.logOutOfProvider('spare');
    await product.switchModel(DEFAULT_MODEL.modelName);
    await product.send('And now?');
    await product.waitIdle();
    await product.expectReply('The first provider carries on.');
    await product.restart();
    await expect(product.switchModel(SPARE), '重启后模型菜单里不再有被移除服务商的模型').rejects.toThrow('offers only');
    await product.send('And after a restart?');
    await product.waitIdle();
    await product.expectReply('Still the first provider.');

    const requests = model.requests('main');
    expect(requests.map((request) => request.view.model), '移除服务商后请求发给剩下的服务商').toEqual(['spare-model', DEFAULT_MODEL.modelName, DEFAULT_MODEL.modelName]);
    expect(requests.slice(1).filter((request) => request.authorization?.endsWith('sk-spare')), '移除后的请求不再带被移除服务商的密钥').toEqual([]);
    expect(requests[2]?.texts('assistant'), '移除服务商前后的回复都留在会话里').toEqual(['The spare provider answers.', 'The first provider carries on.']);
  },
);
