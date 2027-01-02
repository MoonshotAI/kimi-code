import { say } from '@moonshot-ai/testkit/model';

import { expect, observedMismatch, selfTest, selfTestCase } from '../support/scenario';

const OPENER = 'Start the conversation.';

selfTest('recallPrevious', {
  positive: {
    'walks back through the earlier prompts, newest first': {
      run: async ({ product, model }) => {
        model.script(say('Started.'), say('First.'), say('Second.'));
        await product.send(OPENER);
        await product.waitIdle();
        await product.send('The older prompt.');
        await product.waitIdle();
        await product.send('The newer prompt.');
        await product.waitIdle();
        await product.recallPrevious();
        await product.expectComposer('The newer prompt.');
        await product.recallPrevious();
        await product.expectComposer('The older prompt.');
      },
    },
    'reads a command it brought back, which the input box highlights behind the cursor': selfTestCase(
      { onlyOn: ['tui'], reason: 'Only the terminal input box is read from colored cells, and only there does /title set a name.' },
      async ({ product, model }) => {
        model.script(say('Started.'));
        await product.send(OPENER);
        await product.waitIdle();
        await product.renameSession('Release plan');
        await product.recallPrevious();
        await product.expectCaret({ before: '', after: '/title' });
      },
    ),
  },
  negative: {
    'fails when no prompt has been sent yet': {
      run: async ({ product }) => {
        await expect(product.recallPrevious()).rejects.toMatchObject(observedMismatch('found no earlier prompt'));
        await product.expectComposer('');
      },
    },
    'refuses to walk the history from text it did not recall': {
      run: async ({ product, model }) => {
        model.script(say('Started.'), say('Noted.'));
        await product.send(OPENER);
        await product.waitIdle();
        await product.send('The prompt that undo brings back.');
        await product.waitIdle();
        await product.undo();
        await expect(product.recallPrevious()).rejects.toThrow('needs an empty');
        await product.expectComposer('The prompt that undo brings back.');
      },
    },
  },
});
