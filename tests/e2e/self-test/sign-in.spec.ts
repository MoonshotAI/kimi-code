import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('signIn', {
  positive: {
    'signs in to the Kimi account from the account menu, and the conversation goes on with the same model': {
      kimiAccount: true,
      run: async ({ product, model, kimi }) => {
        model.script(say('Before signing in.'), say('After signing in.'));
        await product.send('Say something first.');
        await product.waitIdle();
        await product.expectReply('Before signing in.');
        await product.signIn();
        expect(kimi.requests('device-authorization')).toHaveLength(1);
        expect(kimi.requests('sign-in-page')).toHaveLength(1);
        await product.send('Are you still the same model?');
        await product.waitIdle();
        await product.expectReply('After signing in.');
        expect(model.requests('main')).toHaveLength(2);
      },
    },
  },
  negative: {
    'fails when the user is signed in already': {
      kimiAccount: true,
      run: async ({ product, model, kimi }) => {
        await product.signIn();
        await expect(product.signIn()).rejects.toThrow('signed in already');
        expect(kimi.requests('device-authorization')).toHaveLength(1);
        kimi.title('Still there');
        model.script(say('Still here.'));
        await product.send('Still there?');
        await product.waitIdle();
        await product.expectReply('Still here.');
      },
    },
  },
});
