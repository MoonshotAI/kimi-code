import { say } from '@moonshot-ai/testkit/model';

import { busyTerminal, expect, occupyImportedSession, selfTest, selfTestCase, TERMINAL_AND_WEB } from '../support/scenario';

selfTest('retryStillInUse', {
  positive: {
    'sees Desktop offer to take an imported session over while the terminal still replies': selfTestCase(
      { onlyOn: ['desktop'], reason: 'Desktop imports sessions created by another client.' },
      async (context) => {
        const { product, model } = context;
        const terminal = await occupyImportedSession(context, 'Check the crates.', 'Check the road.', 'Clear.', 'Here now.');
        await product.sendWhileInUse('Are you there?', 'Kimi Code CLI');
        await product.retryStillInUse();
        expect(model.requests('main')).toHaveLength(3);
        await product.takeOver();
        await product.waitIdle();
        await product.expectReply('Here now.');
        await terminal.waitIdle();
      },
    ),
    'sees the offer to take the session over while the other terminal still replies': {
      ...TERMINAL_AND_WEB,
      run: async (context) => {
        const { product, model } = context;
        const terminal = await busyTerminal(context);
        model.script(say('Here now.'));
        await product.sendWhileInUse('Are you there?', 'Kimi Code CLI');
        await product.retryStillInUse();
        expect(model.requests('main')).toHaveLength(2);
        await product.takeOver();
        await product.waitIdle();
        await product.expectReply('Here now.');
        await terminal.waitIdle();
      },
    },
  },
  negative: {
    'fails without a "Session in use" prompt to answer': {
      run: async ({ product }) => {
        await expect(product.retryStillInUse()).rejects.toThrow('call sendWhileInUse() first');
        await product.expectComposer('');
      },
    },
    'fails when the other terminal has left, because Retry sends the message': {
      ...TERMINAL_AND_WEB,
      run: async (context) => {
        const { product, model } = context;
        const terminal = await busyTerminal(context);
        await product.sendWhileInUse('Are you there?', 'Kimi Code CLI');
        model.hold('busy').release();
        await terminal.waitIdle();
        await terminal.exit();
        model.script(say('Here now.'));
        await expect(product.retryStillInUse()).rejects.toThrow('the session was no longer in use');
        await product.waitIdle();
        await product.expectReply('Here now.');
      },
    },
  },
});
