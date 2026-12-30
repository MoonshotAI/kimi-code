import { say } from '@moonshot-ai/testkit/model';

import { DEFAULT_MODEL, deviceHeaderNames, expect, scenario } from '../../support/scenario';

scenario(
  'uses the configured headers on every turn with a provider and drops them when the user switches back',
  { provider: { type: 'kimi' } },
  async ({ product, model, configure }) => {
    model.script(say('Ready for questions.'), say('The next release is in June.'), say('It ships on Monday.'), say('I will note the date.'));
    await product.send('Start a release discussion.');
    await product.waitIdle();

    await configure((config) => ({
      ...config,
      providers: {
        ...config.providers,
        gateway: { type: 'openai', apiKey: 'sk-gateway', baseUrl: model.baseUrl, customHeaders: { 'X-Workspace-Tag': 'release-team' } },
      },
      models: { ...config.models, release: { provider: 'gateway', model: 'release-model', maxContextSize: 262_144 } },
    }));
    await product.restart();
    await product.switchModel('release-model');
    await product.send('When is the release?');
    await product.waitIdle();
    await product.expectReply('The next release is in June.');
    await product.send('Which day?');
    await product.waitIdle();
    await product.expectReply('It ships on Monday.');

    await product.switchModel(DEFAULT_MODEL.modelName);
    await product.send('Record the plan.');
    await product.waitIdle();
    await product.expectReply('I will note the date.');
    const requests = model.requests('main');
    expect(requests.map((request) => request.view.model), '先用默认模型，切到新服务商连续问两次，再切回默认模型').toEqual([DEFAULT_MODEL.modelName, 'release-model', 'release-model', DEFAULT_MODEL.modelName]);
    expect(requests.map((request) => request.headers['x-workspace-tag']), '只有发给新服务商的两次对话请求带它的自定义头').toEqual([undefined, 'release-team', 'release-team', undefined]);
    expect(requests.flatMap(deviceHeaderNames), '自定义地址上的 Kimi 和 OpenAI 兼容服务都不应收到设备身份头').toEqual([]);
  },
);
