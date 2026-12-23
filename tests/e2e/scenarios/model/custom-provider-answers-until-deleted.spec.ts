import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const ALT_MODEL = 'Alt Seven';
const IDENTITY_HEADERS = ['x-msh-platform', 'x-msh-version', 'x-msh-device-name', 'x-msh-device-model', 'x-msh-os-version', 'x-msh-device-id'];
const FIRST = 'Summarise the open pull requests.';
const AFTER_RESTART = 'Which one is the oldest?';
const AFTER_DELETE = 'Is anyone still listening?';

scenario(
  'answers from a custom provider the user added, keeps it after a restart, and asks for another model once the provider is deleted',
  {
    onlyOn: ['desktop', 'web'],
    reason:
      'Only Desktop and Web have a settings form where the user types the address, the key and the models of a provider; the terminal UI adds providers from a catalog or a registry, and ACP has no request that adds one.',
  },
  async ({ product, model }) => {
    model.script(say('Alt Lab lists two pull requests.'), say('Alt Lab says the first one is older.'), say('The default model is listening.'));

    await product.addProvider({ name: 'Alt Lab', apiKey: 'sk-alt-key', baseUrl: model.baseUrl, models: [{ id: 'alt-model-7', contextSize: 262_144, displayName: ALT_MODEL }] });
    await product.switchModel(ALT_MODEL);
    await product.send(FIRST);
    await product.waitIdle();
    await product.expectReply('Alt Lab lists two pull requests.');

    await product.restart();
    await product.send(AFTER_RESTART);
    await product.waitIdle();
    await product.expectReply('Alt Lab says the first one is older.');

    const alt = model.requests('main');
    expect(alt.map((request) => request.view.model), '重启前后都使用自定义服务商的模型').toEqual(['alt-model-7', 'alt-model-7']);
    for (const request of alt) expect(request.authorization, '自定义服务商请求使用用户填写的密钥').toMatch(/ sk-alt-key$/);
    expect(alt.flatMap((request) => Object.keys(request.headers).filter((name) => IDENTITY_HEADERS.includes(name.toLowerCase()))), '自定义服务商请求不带设备身份头').toEqual([]);

    await product.deleteProvider('Alt Lab');
    await product.sendWithoutModel(AFTER_DELETE);
    expect(model.requests('main'), '删除服务商后未选模型时不发请求').toHaveLength(2);

    await product.switchModel('testkit-model');
    await product.submit(AFTER_DELETE);
    await product.waitIdle();
    await product.expectReply('The default model is listening.');
    const last = model.requests('main').at(-1);
    expect(last?.view.model, '选回默认模型后消息发给默认模型').toBe('testkit-model');
    expect(last?.authorization, '选回默认模型后使用默认服务商的密钥').toMatch(/ sk-testkit$/);
  },
);
