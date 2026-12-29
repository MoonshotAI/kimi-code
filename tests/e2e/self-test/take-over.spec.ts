import { held, say } from '@moonshot-ai/testkit/model';

import { busyTerminal, expect, occupyImportedSession, selfTest, selfTestCase, TERMINAL_AND_WEB } from '../support/scenario';

selfTest('takeOver', {
  positive: {
    'gets an imported session from a replying terminal without a second confirmation and sends the message once': selfTestCase(
      { onlyOn: ['desktop'], reason: 'Desktop imports sessions created by another client.' },
      async (context) => {
        const { product, model } = context;
        const terminal = await occupyImportedSession(context, 'Check the crates.', 'Check the road.', 'Clear.', 'Here now.');
        await product.sendWhileInUse('Are you there?', 'Kimi Code CLI');
        await product.retryStillInUse();
        await product.takeOver();
        await product.waitIdle();
        await product.expectReply('Here now.');
        await terminal.waitIdle();
        expect(model.requests('main').at(-1)?.userTextsSinceReply).toEqual(['Check the road.', 'Are you there?']);
      },
    ),
    'sends the message once the other terminal is idle and hands the session over': {
      ...TERMINAL_AND_WEB,
      run: async (context) => {
        const { product, model, idleSessionsReleased } = context;
        const terminal = await busyTerminal(context);
        await product.sendWhileInUse('Are you there?', 'Kimi Code CLI');
        await product.retryStillInUse();
        model.hold('busy').release();
        await terminal.waitIdle();
        await idleSessionsReleased();
        model.script(say('Here now.'));
        await product.takeOver();
        await product.waitIdle();
        await product.expectReply('Here now.');
        expect(model.requests('main').at(-1)?.userTextsSinceReply).toEqual(['Are you there?']);
      },
    },
    'interrupts the other terminal while it is still replying and sends the message': {
      ...TERMINAL_AND_WEB,
      run: async (context) => {
        const { product, model } = context;
        const terminal = await busyTerminal(context);
        model.script(say('Here now.'));
        await product.sendWhileInUse('Are you there?', 'Kimi Code CLI');
        await product.retryStillInUse();
        await product.takeOver();
        await product.waitIdle();
        await product.expectReply('Here now.');
        await terminal.waitIdle();
        expect(model.requests('main').at(-1)?.userTextsSinceReply).toEqual(['Keep working.', 'Are you there?']);
      },
    },
  },
  negative: {
    'fails without a "Session still in use" prompt to answer': {
      run: async ({ product }) => {
        await expect(product.takeOver()).rejects.toThrow('call sendWhileInUse() and retryStillInUse() first');
        await product.expectComposer('');
      },
    },
    'fails when the prompt was already cancelled': selfTestCase(
      { onlyOn: ['web'], reason: 'cancelBusySend() is only implemented on window surfaces.' },
      async ({ product, model, secondTerminal, idleSessionsReleased }) => {
        model.script(say('Ready.'), held('busy', say('Done over there.')));
        const terminal = await secondTerminal();
        await terminal.send('Get ready.');
        await terminal.waitIdle();
        await product.restart();
        await product.expectTranscript('Ready.');
        await idleSessionsReleased();
        await terminal.send('Keep working.');
        await model.hold('busy').reached();
        await product.sendWhileInUse('Are you there?', 'Kimi Code CLI');
        await product.cancelBusySend();
        await expect(product.takeOver()).rejects.toThrow('call sendWhileInUse() and retryStillInUse() first');
        await product.expectComposer('Are you there?');
        model.hold('busy').release();
        await terminal.waitIdle();
      },
    ),
  },
});
