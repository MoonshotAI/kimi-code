import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('logout', {
  positive: {
    'signs the user out, so the next sign-in gets a new token': {
      account: 'signed-out',
      run: async ({ product, model, account }) => {
        model.script(say('Signed in.'));
        await product.login();
        await product.send('Hello.');
        await product.waitIdle();
        await product.expectReply('Signed in.');
        const token = account.accessToken;
        await product.logout();
        await product.login();
        expect(account.accessToken).not.toBe(token);
        expect(account.requests('model').map((request) => request.accessToken)).toEqual([token]);
      },
    },
  },
  negative: {
    'fails when the scenario gave the product no account to sign out of': {
      run: async ({ product, model }) => {
        model.script(say('Still on the configured model.'));
        await expect(product.logout()).rejects.toThrow('account: "signed-out"');
        await product.send('Hello.');
        await product.waitIdle();
        await product.expectReply('Still on the configured model.');
      },
    },
    'fails when nobody is signed in': {
      account: 'signed-out',
      run: async ({ product, model }) => {
        model.script(say('Signed in.'));
        await product.login();
        await product.send('Hello.');
        await product.waitIdle();
        await product.expectReply('Signed in.');
        await product.logout();
        await expect(product.logout()).rejects.toThrow('nobody signed in');
        await product.expectReply('Signed in.');
      },
    },
  },
});
