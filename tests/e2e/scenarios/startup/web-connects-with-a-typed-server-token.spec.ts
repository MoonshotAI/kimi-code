import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'connects after the user opens kimi web at its address without the token and types the token it printed, and stays connected after a restart',
  {
    onlyOn: ['web'],
    reason: 'Only the Web UI is opened at an address, so only there does a user type the server token kimi web prints.',
    serverToken: 'typed',
  },
  async ({ product, model }) => {
    model.script(say('Connected and answering.'), say('Still connected.'));

    await product.send('Are you there?');
    await product.waitIdle();
    await product.expectReply('Connected and answering.');

    await product.restart();
    await product.send('Still there?');
    await product.waitIdle();
    await product.expectReply('Still connected.');
    expect(model.requests('main')[1]?.texts('user'), '重启后接着聊的请求带着重启前的提问').toContain('Are you there?');
  },
);
