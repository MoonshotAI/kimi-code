import { say } from '@moonshot-ai/testkit/model';

import { DEFAULT_MODEL, expect, scenario } from '../../support/scenario';

const SPARE = 'Spare Model';

scenario(
  'keeps a model the user switched to for one session when that session is reopened, while another terminal still starts with the default',
  {
    onlyOn: ['tui'],
    reason: 'Only the terminal UI has a key that switches the model without saving it as the default.',
    config: { models: { spare: { provider: 'testkit', model: 'testkit-spare', maxContextSize: 262_144, displayName: SPARE } } },
  },
  async ({ product, model, secondTerminal }) => {
    model.script(say('The spare model answers.'), say('The spare model again.'), say('The default model answers.'));

    await product.switchModelForSession(SPARE);
    await product.send('Answer with the spare model.');
    await product.waitIdle();
    await product.restart();
    await product.send('Which model is this?');
    await product.waitIdle();
    await product.expectReply('The spare model again.');

    const terminal = await secondTerminal();
    await terminal.send('Answer in another terminal.');
    await terminal.waitIdle();
    await terminal.expectReply('The default model answers.');
    await terminal.exit();

    expect(
      model.requests('main').map((request) => request.view.model),
      '只在本会话切换的模型重启后仍留在这个会话里，另开的终端用默认模型',
    ).toEqual(['testkit-spare', 'testkit-spare', DEFAULT_MODEL.modelName]);
  },
);
