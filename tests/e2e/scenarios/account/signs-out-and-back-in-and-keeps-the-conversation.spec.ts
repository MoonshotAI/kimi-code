import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'goes on with the same conversation after the user signs out and back in, on the new sign-in',
  {
    account: 'signed-out',
    except: {
      acp: 'Product gap: after logout and a sign-in from the terminal, kimi acp keeps answering the session the editor already had with "Model … is not configured in config.toml"; only a new session picks up the account again.',
    },
  },
  async ({ product, model, account }) => {
    model.script(say('Noted: lantern.'), say('You asked me to remember lantern.'));

    await product.login();
    await product.send('Remember the word lantern.');
    await product.waitIdle();
    await product.expectReply('Noted: lantern.');
    const firstToken = account.accessToken;

    await product.logout();
    await product.login();
    await product.send('Which word did I ask you to remember?');
    await product.waitIdle();
    await product.expectReply('You asked me to remember lantern.');

    const requests = model.requests('main');
    expect(requests).toHaveLength(2);
    expect(requests[1]?.texts('user').join('\n')).toContain('Remember the word lantern.');
    expect(account.logins().map((login) => login.state)).toEqual(['signed-in', 'signed-in']);
    expect(account.accessToken).not.toBe(firstToken);
    expect([...new Set(account.requests('model').filter((request) => request.accepted).map((request) => request.accessToken))]).toEqual([firstToken, account.accessToken]);
  },
);
