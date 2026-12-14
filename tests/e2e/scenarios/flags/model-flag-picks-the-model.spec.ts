import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'answers with the model the user picks with -m, also after reopening the session',
  {
    onlyOn: ['tui'],
    reason: 'Only the terminal UI is started from a shell with command-line arguments.',
    args: ['-m', 'testkit-large'],
    config: { models: { 'testkit-large': { provider: 'testkit', model: 'testkit-large', maxContextSize: 262_144 } } },
  },
  async ({ product, model }) => {
    model.script(say('From the large model.'), say('Still the large model.'));

    await product.send('Which model answers?');
    await product.waitIdle();
    await product.expectReply('From the large model.');

    await product.restart();
    await product.send('And now?');
    await product.waitIdle();
    await product.expectReply('Still the large model.');

    expect(model.requests('main').map((request) => request.view.model), '重启前后都使用 -m 指定的模型').toEqual(['testkit-large', 'testkit-large']);
  },
);
