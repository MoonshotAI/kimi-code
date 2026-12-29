import { held, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const FIRST = 'Plan the parser before we start.';

selfTest('sendWithoutSignIn', {
  positive: {
    'asks the user to sign in and sends nothing while no model is configured, then sends after the user signs in': {
      kimiAccount: true,
      run: async ({ product, model, configure }) => {
        await configure((config) => ({ ...config, defaultModel: undefined, models: undefined, providers: undefined }));
        await product.restart();
        await product.sendWithoutSignIn(FIRST);
        expect(model.requests('main')).toHaveLength(0);
        await product.signIn();
        model.script(say('Signed in; here is the plan.'));
        await product.submit(FIRST);
        await product.waitIdle();
        await product.expectReply('Signed in; here is the plan.');
        expect(model.requests('main')).toHaveLength(1);
      },
    },
  },
  negative: {
    'fails when a model is configured, because the message goes out': {
      kimiAccount: true,
      run: async ({ product, model }) => {
        model.script(say('Sent straight away.'));
        await expect(product.sendWithoutSignIn(FIRST)).rejects.toThrow('it sent');
        await product.waitIdle();
        await product.expectReply('Sent straight away.');
        expect(model.requests('main')).toHaveLength(1);
      },
    },
    'fails while a turn is running': {
      kimiAccount: true,
      run: async ({ product, model }) => {
        model.script(held('busy', say('Finished before anything else was sent.'), 1));
        await product.send('Take your time.');
        await model.hold('busy').reached();
        await expect(product.sendWithoutSignIn(FIRST)).rejects.toThrow('needs an idle product');
        model.hold('busy').release();
        await product.waitIdle();
        await product.expectReply('Finished before anything else was sent.');
        expect(model.requests('main')).toHaveLength(1);
      },
    },
  },
});
