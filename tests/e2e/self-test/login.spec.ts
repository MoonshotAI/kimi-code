import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('login', {
  positive: {
    'signs a new install in, and the product chats with the model the account offers': {
      account: 'signed-out',
      run: async ({ product, model, account }) => {
        model.script(say('Signed in and ready.'));
        await product.login();
        await product.send('Are you there?');
        await product.waitIdle();
        await product.expectReply('Signed in and ready.');
        expect(account.logins().map((login) => login.state)).toEqual(['signed-in']);
        expect(model.requests('main').map((request) => request.view.model)).toEqual([account.modelName]);
      },
    },
    'signs in again after the user signed out, and the conversation goes on': {
      account: 'signed-out',
      except: {
        acp: 'Product gap: after logout and a sign-in from the terminal, kimi acp keeps answering the session the editor already had with "Model … is not configured in config.toml"; only a new session picks up the account again.',
      },
      run: async ({ product, model, account }) => {
        model.script(say('Back again.'));
        await product.login();
        await product.logout();
        await product.login();
        await product.send('Hello after signing in again.');
        await product.waitIdle();
        await product.expectReply('Back again.');
        expect(account.logins().map((login) => login.state)).toEqual(['signed-in', 'signed-in']);
        expect(account.requests('model').at(-1)?.accessToken).toBe(account.accessToken);
      },
    },
  },
  negative: {
    'fails when the scenario gave the product no account to sign in to': {
      run: async ({ product, model }) => {
        model.script(say('Still on the configured model.'));
        await expect(product.login()).rejects.toThrow('account: "signed-out"');
        await product.send('Hello.');
        await product.waitIdle();
        await product.expectReply('Still on the configured model.');
      },
    },
    'fails when the user declines the sign-in in the browser, and signs in on the next try': {
      account: 'signed-out',
      run: async ({ product, model, account }) => {
        model.script(say('Signed in on the second try.'));
        account.declineNext();
        await expect(product.login()).rejects.toThrow('did not finish');
        await product.login();
        await product.send('Hello.');
        await product.waitIdle();
        await product.expectReply('Signed in on the second try.');
        expect(account.logins().map((login) => login.state)).toEqual(['denied', 'signed-in']);
      },
    },
    'fails when someone is signed in already': {
      account: 'signed-out',
      run: async ({ product, model, account }) => {
        model.script(say('Signed in once.'));
        await product.login();
        await expect(product.login()).rejects.toThrow('signed in already');
        await product.send('Hello.');
        await product.waitIdle();
        await product.expectReply('Signed in once.');
        expect(account.logins()).toHaveLength(1);
      },
    },
  },
});
