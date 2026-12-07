import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('sendFeedback', {
  positive: {
    'submits feedback with /feedback, and the conversation only when the user ticks it': {
      kimiAccount: true,
      run: async ({ product, model, kimi }) => {
        model.script(say('Here is the answer.'));
        await product.send('Answer something.');
        await product.waitIdle();
        await product.expectReply('Here is the answer.');
        await product.signIn();
        await product.sendFeedback('The answer was fine.');
        await product.sendFeedback('Please look at this conversation.', { conversation: true });
        await expect.poll(() => kimi.feedback()[1]?.uploads.length, { timeout: 30_000 }).toBe(1);
        const [plain, withConversation] = kimi.feedback();
        expect(plain?.body).toMatchObject({ content: 'The answer was fine.' });
        expect(plain?.uploads).toEqual([]);
        expect(withConversation?.body).toMatchObject({ content: 'Please look at this conversation.' });
      },
    },
  },
  negative: {
    'fails when the user is not signed in, because the product asks for a sign-in instead': {
      kimiAccount: true,
      run: async ({ product, model, kimi }) => {
        model.script(say('Nothing to sign.'));
        await product.send('Say something.');
        await product.waitIdle();
        await product.expectReply('Nothing to sign.');
        await expect(product.sendFeedback('Sent without an account.')).rejects.toThrow('sign in first');
        expect(kimi.feedback()).toEqual([]);
      },
    },
    'fails when asked to submit the conversation before there is one': {
      kimiAccount: true,
      run: async ({ product, kimi }) => {
        await product.expectComposer('');
        await product.signIn();
        await expect(product.sendFeedback('Nothing to attach yet.', { conversation: true })).rejects.toThrow('offers no');
        expect(kimi.feedback()).toEqual([]);
      },
    },
  },
});
