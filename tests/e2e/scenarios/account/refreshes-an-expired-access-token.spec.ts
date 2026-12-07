import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'refreshes an access token the account no longer accepts, and answers without asking the user to sign in again',
  { kimiAccount: 'only' },
  async ({ product, model, kimi }) => {
    model.script(say('Before the token expired.'), say('After the token expired.'));

    await product.signIn();
    await product.send('First question.');
    await product.waitIdle();
    await product.expectReply('Before the token expired.');
    const firstToken = kimi.accessToken;

    kimi.expireAccessToken();
    await product.send('Second question.');
    await product.waitIdle();
    await product.expectReply('After the token expired.');

    expect(model.requests('main')).toHaveLength(2);
    expect(kimi.signIns()).toHaveLength(1);
    expect(kimi.requests('refresh')).toHaveLength(1);
    expect(kimi.accessToken).not.toBe(firstToken);
    expect(kimi.requests('model').at(-1)?.accessToken).toBe(kimi.accessToken);
  },
);
