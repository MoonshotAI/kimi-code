import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const DESKTOP_AND_WEB = {
  onlyOn: ['desktop', 'web'],
  reason: 'Only Desktop and Web render the composer model menu as a positioned popup with a pixel width range.',
} as const;

const MEDIUM_MODEL = 'Example Frontier Model Pro 1124';
const LONG_MODEL = 'Example Frontier Model 2026 Experimental Ultra Long Name Extended Edition With Extra Verbose Alias Suffix';

scenario(
  'keeps the model menu at its 240px floor when model names are short',
  DESKTOP_AND_WEB,
  async ({ product, model }) => {
    model.script(say('Ready with the default model.'));
    await product.expectModelMenuLayout({ minWidth: 240, maxWidth: 240 });
    await product.expectModelMenuLayout({ minWidth: 240, maxWidth: 240, search: 'testkit' });
    await product.send('Hello from the default model.');
    await product.waitIdle();
    await product.expectReply('Ready with the default model.');
    expect(model.requests('main').at(-1)?.view.model, '菜单打开又关上后对话照常：请求仍发给默认模型').toBe('testkit-model');
  },
);

scenario(
  'adapts the model menu width between 240px and 360px for medium model names',
  {
    ...DESKTOP_AND_WEB,
    config: {
      models: { medium: { provider: 'testkit', model: 'testkit-medium', maxContextSize: 262_144, displayName: MEDIUM_MODEL } },
    },
  },
  async ({ product, model }) => {
    model.script(say('Answered by the medium model.'));
    await product.expectModelMenuLayout({ minWidth: 241, maxWidth: 359, search: 'Example' });
    await product.switchModel(MEDIUM_MODEL);
    await product.expectModelMenuLayout({ minWidth: 241, maxWidth: 359 });
    await product.send('Which model answers?');
    await product.waitIdle();
    await product.expectReply('Answered by the medium model.');
    expect(model.requests('main').at(-1)?.view.model, '在加宽的菜单里切换模型生效：请求发给中等长度名字的模型').toBe('testkit-medium');
  },
);

scenario(
  'caps the model menu at 360px for long model names while keeping provider labels clear',
  {
    ...DESKTOP_AND_WEB,
    config: {
      models: { extreme: { provider: 'testkit', model: 'testkit-extreme', maxContextSize: 262_144, displayName: LONG_MODEL } },
    },
  },
  async ({ product, model }) => {
    model.script(say('Still on the default model.'));
    await product.expectModelMenuLayout({ minWidth: 360, maxWidth: 360, search: 'Example' });
    await product.send('Confirm the composer is clear.');
    await product.waitIdle();
    await product.expectReply('Still on the default model.');
    expect(model.requests('main').at(-1)?.view.model, '只搜索不切换：请求仍发给默认模型').toBe('testkit-model');
  },
);
