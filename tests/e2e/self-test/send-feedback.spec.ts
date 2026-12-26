import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const FIRST_RECEIPT = 'Feedback submitted · ID 1';
const PICTURE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC', 'base64');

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
    'finds the receipt of the second feedback when the first receipt goes away while the service is still answering': {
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
        const second = kimi.holdNext('feedback');
        await Promise.all([product.sendFeedback('The second feedback.'), second.reached().then(() => expect.poll(firstReceiptShown, { timeout: 20_000 }).toBe(false)).finally(() => { second.release(); })]);
        expect(kimi.feedback().map((record) => record.body['content'])).toEqual(['The first feedback.', 'The second feedback.']);
      },
    },
    'picks an image in the dialog and submits it with the feedback': {
      kimiAccount: true,
      workspace: { 'shots/screen.png': PICTURE },
      run: async ({ product, model, kimi }) => {
        model.script(say('Here is the answer.'));
        await product.send('Answer something.');
        await product.waitIdle();
        await product.expectReply('Here is the answer.');
        await product.signIn();
        await product.sendFeedback('The screen looks off.', { media: ['shots/screen.png'] });
        await expect.poll(() => kimi.feedback()[0]?.uploads[0]?.completion, { timeout: 30_000 }).toBeDefined();
        expect(kimi.feedback()[0]?.uploads[0]?.request).toMatchObject({ file_name: 'screen.png' });
      },
    },
    'ticks the diagnostic logs on Desktop': {
      kimiAccount: true,
      onlyOn: ['desktop'],
      reason: 'Only Desktop offers diagnostic logs.',
      run: async ({ product, model, kimi }) => {
        model.script(say('Here is the answer.'));
        await product.send('Answer something.');
        await product.waitIdle();
        await product.expectReply('Here is the answer.');
        await product.signIn();
        await product.sendFeedback('The app froze.', { diagnostics: true });
        await expect.poll(() => kimi.feedback()[0]?.uploads.length, { timeout: 30_000 }).toBe(1);
        expect(kimi.feedback()[0]?.body).toMatchObject({ info: { upload_logs: true } });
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
    'fails when the dialog refuses the picked file': {
      kimiAccount: true,
      workspace: { 'shots/empty.png': '' },
      run: async ({ product, kimi }) => {
        await product.expectComposer('');
        await product.signIn();
        await expect(product.sendFeedback('An empty picture.', { media: ['shots/empty.png'] })).rejects.toThrow('the dialog says');
        expect(kimi.feedback()).toEqual([]);
      },
    },
    'fails when asked for diagnostic logs on the web, which cannot collect them': {
      kimiAccount: true,
      onlyOn: ['web'],
      reason: 'Only the web UI lacks the diagnostic logs option among the surfaces that send feedback.',
      run: async ({ product, kimi }) => {
        await product.expectComposer('');
        await product.signIn();
        await expect(product.sendFeedback('Logs, please.', { diagnostics: true })).rejects.toThrow('offers no "Submit diagnostics (logs and crash reports)"');
        expect(kimi.feedback()).toEqual([]);
      },
    },
  },
});
