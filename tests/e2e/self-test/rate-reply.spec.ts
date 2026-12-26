import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const FIRST_RECEIPT = 'Feedback submitted · ID 1';

selfTest('rateReply', {
  positive: {
    'likes a reply, dislikes another with reasons, removes a rating and dislikes without details': {
      kimiAccount: true,
      run: async ({ product, model, kimi }) => {
        model.script(say('First answer.'), say('Second answer.'));
        await product.send('Answer once.');
        await product.waitIdle();
        await product.expectReply('First answer.');
        await product.send('Answer again.');
        await product.waitIdle();
        await product.expectReply('Second answer.');
        await product.signIn();
        await product.rateReply('First answer.', 'up');
        await product.rateReply('Second answer.', 'down', { reasons: ['incorrect'], text: 'It missed a case.' });
        await product.rateReply('First answer.', 'none');
        await product.rateReply('First answer.', 'down');
        const ratings = kimi.feedback().map((record) => (record.body['info'] as Record<string, unknown>)['rating']);
        expect(ratings).toEqual(['up', 'down', 'down']);
      },
    },
    'finds the receipt of the rating when the receipt of an earlier feedback goes away while the service is still answering': {
      kimiAccount: true,
      run: async ({ product, model, kimi }) => {
        model.script(say('Here is the answer.'));
        await product.send('Answer something.');
        await product.waitIdle();
        await product.expectReply('Here is the answer.');
        await product.signIn();
        await product.sendFeedback('The first feedback.');
        await product.expectNotice(FIRST_RECEIPT);
        const firstReceiptShown = (): Promise<boolean> => product.expectNotice(FIRST_RECEIPT).then(() => true, () => false);
        const details = kimi.holdNext('feedback-update');
        await Promise.all([
          product.rateReply('Here is the answer.', 'down', { reasons: ['incorrect'] }),
          details.reached().then(() => expect.poll(firstReceiptShown, { timeout: 20_000 }).toBe(false)).finally(() => { details.release(); }),
        ]);
        expect(kimi.feedback()).toHaveLength(2);
      },
    },
  },
  negative: {
    'fails when the user is not signed in, because the product asks for a sign-in instead': {
      kimiAccount: true,
      run: async ({ product, model, kimi }) => {
        model.script(say('Nothing to rate.'));
        await product.send('Say something.');
        await product.waitIdle();
        await product.expectReply('Nothing to rate.');
        await expect(product.rateReply('Nothing to rate.', 'up')).rejects.toThrow('sign in first');
        expect(kimi.feedback()).toEqual([]);
      },
    },
    'fails for a reply the conversation does not show, a rating that is not there to remove, a reply rated already and details on a like': {
      kimiAccount: true,
      run: async ({ product, model, kimi }) => {
        model.script(say('Here it is.'));
        await product.send('Say it.');
        await product.waitIdle();
        await product.expectReply('Here it is.');
        await product.signIn();
        await expect(product.rateReply('Never said.', 'up')).rejects.toThrow(/^rateReply\("Never said\.", "up"\) found no such reply in the conversation\./);
        await expect(product.rateReply('Here it is.', 'none')).rejects.toThrow('found no rating on this reply to remove');
        await expect(product.rateReply('Here it is.', 'up', { reasons: ['other'] })).rejects.toThrow("only for a 'down' rating");
        await product.rateReply('Here it is.', 'up');
        await expect(product.rateReply('Here it is.', 'down')).rejects.toThrow('already rated');
        expect(kimi.feedback()).toHaveLength(1);
      },
    },
  },
});
