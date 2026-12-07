import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'refreshes an access token the account no longer accepts, and answers without asking the user to sign in again',
  { account: 'signed-out' },
  async ({ product, model, account }) => {
    model.script(say('Before the token expired.'), say('After the token expired.'));

    await product.login();
    await product.send('First question.');
    await product.waitIdle();
    await product.expectReply('Before the token expired.');
    const firstToken = account.accessToken;

    account.expireAccessToken();
    await product.send('Second question.');
    await product.waitIdle();
    await product.expectReply('After the token expired.');

    expect(model.requests('main')).toHaveLength(2);
    expect(account.logins()).toHaveLength(1);
    expect(account.requests('refresh').map((request) => request.accepted)).toEqual([true]);
    expect(account.accessToken).not.toBe(firstToken);
    expect(account.requests('model').at(-1)).toMatchObject({ accessToken: account.accessToken, accepted: true });
  },
);
