import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('signOut', {
  positive: {
    'signs the user out, so the next sign-in gets a new token': {
      kimiAccount: 'only',
      run: async ({ product, model, kimi }) => {
        model.script(say('Signed in.'));
        await product.signIn();
        await product.send('Hello.');
        await product.waitIdle();
        await product.expectReply('Signed in.');
        const token = kimi.accessToken;
        await product.signOut();
        await product.signIn();
        expect(kimi.accessToken).not.toBe(token);
        expect(kimi.requests('model').map((request) => request.accessToken)).toEqual([token]);
      },
    },
  },
  negative: {
    'fails when the scenario gave the product no account to sign out of': {
      run: async ({ product, model }) => {
        model.script(say('Still on the configured model.'));
        await expect(product.signOut()).rejects.toThrow('kimiAccount option');
        await product.send('Hello.');
        await product.waitIdle();
        await product.expectReply('Still on the configured model.');
      },
    },
    'fails when nobody is signed in': {
      kimiAccount: 'only',
      run: async ({ product, model }) => {
        model.script(say('Signed in.'));
        await product.signIn();
        await product.send('Hello.');
        await product.waitIdle();
        await product.expectReply('Signed in.');
        await product.signOut();
        await expect(product.signOut()).rejects.toThrow('nobody signed in');
        await product.expectReply('Signed in.');
      },
    },
  },
});
