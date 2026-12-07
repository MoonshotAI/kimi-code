import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'signs a new install in to a Kimi account, chats with the model the account offers, and stays signed in after a restart',
  { account: 'signed-out' },
  async ({ product, model, account }) => {
    model.script(say('Hello from your Kimi plan.'), say('Still signed in.'));

    await product.login();
    await product.send('Hi there');
    await product.waitIdle();
    await product.expectReply('Hello from your Kimi plan.');

    await product.restart();
    await product.send('Are you still there?');
    await product.waitIdle();
    await product.expectReply('Still signed in.');

    const requests = model.requests('main');
    expect(requests).toHaveLength(2);
    expect(requests.map((request) => request.view.model)).toEqual([account.modelName, account.modelName]);
    expect(requests[1]?.texts('user').join('\n')).toContain('Hi there');
    expect(account.logins()).toHaveLength(1);
    expect([...new Set(account.requests('model').map((request) => request.accessToken))]).toEqual([account.accessToken]);
  },
);
