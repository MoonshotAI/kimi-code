import { held, say } from '@moonshot-ai/testkit/model';

import { expect, occupyImportedSession, selfTest, selfTestCase } from '../support/scenario';

selfTest('cancelBusySend', {
  positive: {
    'restores the draft of an imported session': selfTestCase(
      { onlyOn: ['desktop'], reason: 'Desktop imports sessions created by another client.' },
      async context => {
        const { model, product } = context;
        model.script(say('Ready for dispatch.'), say('Notes saved.'), held('route', say('Clear.')));
        const terminal = await occupyImportedSession(context, 'Check the crates.', 'Check the road.');
        await product.sendWhileInUse('Check the signs.', 'Kimi Code CLI');
        await product.cancelBusySend();
        await product.expectComposer('Check the signs.');
        model.hold('route').release();
        await terminal.waitIdle();
        await terminal.exit();
        expect(model.requests('main')).toHaveLength(3);
      },
    ),
    'restores the unsent message on the Web': selfTestCase(
      { onlyOn: ['web'], reason: 'Web can reopen an active CLI session without importing it.' },
      async ({ product, model, secondTerminal }) => {
        model.script(say('Packed.'), held('checking', say('Ready.')));
        const cli = await secondTerminal();
        await cli.send('Pack the sample.');
        await cli.waitIdle();
        await cli.send('Check the sample.');
        await model.hold('checking').reached();
        await product.restart();
        await product.expectTranscript('Check the sample.');
        await product.sendWhileInUse('Load the sample.', 'Kimi Code CLI');
        await product.cancelBusySend();
        await product.expectComposer('Load the sample.');
        model.hold('checking').release();
        await cli.waitIdle();
        await cli.exit();
        expect(model.requests('main')).toHaveLength(2);
      },
    ),
  },
  negative: {
    'refuses to cancel when the session is idle': {
      run: async ({ product, model }) => {
        await expect(product.cancelBusySend()).rejects.toThrow('needs sendWhileInUse() first');
        await product.expectComposer('');
        expect(model.requests('main')).toHaveLength(0);
      },
    },
  },
});
