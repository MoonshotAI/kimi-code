import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest, selfTestCase } from '../support/scenario';

const NO_CANCEL_BEFORE_THE_BROWSER_ON_WEB = 'The browser that shows kimi web opens the verification page itself and the fake account approves it on load, so the user cannot close the dialog before the browser step.';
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
    'reports a sign-in the user declined in the browser, and signs in on the next try': {
      kimiAccount: 'only',
      run: async ({ product, model, kimi }) => {
        model.script(say('Signed in after declining.'));
        kimi.declineNextSignIn();
        await product.signIn('declined');
        expect(kimi.signIns().map((signIn) => signIn.state)).toEqual(['denied']);
        await product.signIn();
        await product.send('Hello after declining.');
        await product.waitIdle();
        await product.expectReply('Signed in after declining.');
        expect(kimi.signIns().map((signIn) => signIn.state)).toEqual(['denied', 'signed-in']);
        expect(kimi.requests('model').at(-1)?.accessToken).toBe(kimi.accessToken);
      },
    },
    'cancels a sign-in in the product before the browser step, and signs in on the next try': selfTestCase(
      { kimiAccount: true, except: { acp: NO_SIGN_IN_WITH_A_MODEL_OVER_ACP, web: NO_CANCEL_BEFORE_THE_BROWSER_ON_WEB } },
      async ({ product, kimi }) => {
        await product.signIn('cancelled');
        expect(kimi.signIns().map((signIn) => signIn.state)).toEqual(['pending']);
        await product.signIn();
        await product.expectComposer('');
        expect(kimi.signIns().map((signIn) => signIn.state)).toEqual(['pending', 'signed-in']);
      },
    ),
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
    'fails when the scenario expects a declined sign-in but the user approved it': {
      kimiAccount: true,
      except: { acp: NO_SIGN_IN_WITH_A_MODEL_OVER_ACP },
      run: async ({ product, model, kimi }) => {
        model.script(say('The user approved the sign-in.'));
        await expect(product.signIn('declined')).rejects.toThrow('expected the sign-in to be declined');
        expect(kimi.signIns().map((signIn) => signIn.state)).toEqual(['signed-in']);
        await product.send('Hello after approving.');
        await product.waitIdle();
        await product.expectReply('The user approved the sign-in.');
      },
    },
    'fails when the scenario expects a declined terminal sign-in but the user approved it': {
      kimiAccount: 'only',
      onlyOn: ['acp'],
      reason: 'An ACP editor offers terminal sign-in only when no model is configured and session/new requires authentication.',
      run: async ({ product, model, kimi }) => {
        model.script(say('The user approved the terminal sign-in.'));
        await expect(product.signIn('declined')).rejects.toThrow('expected the sign-in to be declined');
        expect(kimi.signIns().map((signIn) => signIn.state)).toEqual(['signed-in']);
        await product.newSession();
        await product.send('Hello after approving in the terminal.');
        await product.waitIdle();
        await product.expectReply('The user approved the terminal sign-in.');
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
