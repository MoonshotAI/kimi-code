import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const NO_SIGN_IN_WITH_A_MODEL_OVER_ACP = 'An ACP editor signs in only after kimi acp answers session/new with authRequired, and with a model configured it never does.';

selfTest('signIn', {
  positive: {
    'signs a new install in, and the product chats with the model the account offers': {
      kimiAccount: 'only',
      run: async ({ product, model, kimi }) => {
        model.script(say('Signed in and ready.'));
        await product.signIn();
        await product.send('Are you there?');
        await product.waitIdle();
        await product.expectReply('Signed in and ready.');
        expect(kimi.signIns().map((signIn) => signIn.state)).toEqual(['signed-in']);
        expect(model.requests('main').map((request) => request.view.model)).toEqual([kimi.modelName]);
      },
    },
    'signs in while another model is configured, and the conversation goes on': {
      kimiAccount: true,
      except: { acp: NO_SIGN_IN_WITH_A_MODEL_OVER_ACP },
      run: async ({ product, model, kimi }) => {
        model.script(say('Before signing in.'), say('After signing in.'));
        await product.send('Say something first.');
        await product.waitIdle();
        await product.expectReply('Before signing in.');
        await product.signIn();
        expect(kimi.requests('device-authorization')).toHaveLength(1);
        expect(kimi.signIns().map((signIn) => signIn.state)).toEqual(['signed-in']);
        await product.send('Are you still there?');
        await product.waitIdle();
        await product.expectReply('After signing in.');
        expect(model.requests('main')).toHaveLength(2);
      },
    },
    'signs in again after the user signed out, and the conversation goes on': {
      kimiAccount: 'only',
      except: {
        acp: 'Product gap: after logout and a sign-in from the terminal, kimi acp keeps answering the session the editor already had with "Model … is not configured in config.toml"; only a new session picks up the account again.',
      },
      run: async ({ product, model, kimi }) => {
        model.script(say('Back again.'));
        await product.signIn();
        await product.signOut();
        await product.signIn();
        await product.send('Hello after signing in again.');
        await product.waitIdle();
        await product.expectReply('Back again.');
        expect(kimi.signIns().map((signIn) => signIn.state)).toEqual(['signed-in', 'signed-in']);
        expect(kimi.requests('model').at(-1)?.accessToken).toBe(kimi.accessToken);
      },
    },
  },
  negative: {
    'fails when the scenario gave the product no account to sign in to': {
      run: async ({ product, model }) => {
        model.script(say('Still on the configured model.'));
        await expect(product.signIn()).rejects.toThrow('kimiAccount option');
        await product.send('Hello.');
        await product.waitIdle();
        await product.expectReply('Still on the configured model.');
      },
    },
    'fails when the user declines the sign-in in the browser, and signs in on the next try': {
      kimiAccount: 'only',
      run: async ({ product, model, kimi }) => {
        model.script(say('Signed in on the second try.'));
        kimi.declineNextSignIn();
        await expect(product.signIn()).rejects.toThrow('did not finish');
        await product.signIn();
        await product.send('Hello.');
        await product.waitIdle();
        await product.expectReply('Signed in on the second try.');
        expect(kimi.signIns().map((signIn) => signIn.state)).toEqual(['denied', 'signed-in']);
      },
    },
    'fails when someone is signed in already': {
      kimiAccount: 'only',
      run: async ({ product, model, kimi }) => {
        model.script(say('Signed in once.'));
        await product.signIn();
        await expect(product.signIn()).rejects.toThrow('signed in already');
        expect(kimi.requests('device-authorization')).toHaveLength(1);
        await product.send('Hello.');
        await product.waitIdle();
        await product.expectReply('Signed in once.');
        expect(kimi.signIns()).toHaveLength(1);
      },
    },
  },
});
