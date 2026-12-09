import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'signs a new install in to a Kimi account, chats with the model the account offers, and stays signed in after a restart',
  { kimiAccount: 'only' },
  async ({ product, model, kimi }) => {
    model.script(say('Hello from your Kimi plan.'), say('Still signed in.'));

    await product.signIn();
    await product.send('Hi there');
    await product.waitIdle();
    await product.expectReply('Hello from your Kimi plan.');

    await product.restart();
    await product.send('Are you still there?');
    await product.waitIdle();
    await product.expectReply('Still signed in.');

    const requests = model.requests('main');
    expect(requests).toHaveLength(2);
    expect(requests.map((request) => request.view.model)).toEqual([kimi.modelName, kimi.modelName]);
    expect(requests[1]?.texts('user').join('\n')).toContain('Hi there');
    expect(kimi.signIns()).toHaveLength(1);
    expect([...new Set(kimi.requests('model').map((request) => request.accessToken))]).toEqual([kimi.accessToken]);
  },
);
