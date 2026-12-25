import { held, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const PROMPT = 'Draft the release notes.';
const QUEUED = 'Use the release profile.';

selfTest('expectQueued', {
  positive: {
    'finds the only message that waits in the queue': {
      run: async ({ product, model }) => {
        model.script(held('drafting', say(['Drafting the ', 'notes now.']), 1), say('Used the release profile.'));
        await product.send(PROMPT);
        await model.hold('drafting').reached();
        await product.queue(QUEUED);
        await product.expectQueued(QUEUED);
        model.hold('drafting').release();
        await product.waitIdle();
        await product.expectReply('Used the release profile.');
      },
    },
  },
  negative: {
    'fails when the message waits in the queue and also shows in the conversation': {
      run: async ({ product, model }) => {
        model.script(say('Used it once.'), held('drafting', say(['Drafting the ', 'notes now.']), 1), say('Used it twice.'));
        await product.send(QUEUED);
        await product.waitIdle();
        await product.send(PROMPT);
        await model.hold('drafting').reached();
        await product.queue(QUEUED);
        await expect(product.expectQueued(QUEUED)).rejects.toThrow('but the conversation shows it too');
        model.hold('drafting').release();
        await product.waitIdle();
        await product.expectReply('Used it twice.');
      },
    },
    'fails when nothing waits in the queue': {
      run: async ({ product, model }) => {
        model.script(say('Drafted the notes.'));
        await product.send(PROMPT);
        await product.waitIdle();
        await expect(product.expectQueued(QUEUED)).rejects.toThrow('the queue');
        await product.expectReply('Drafted the notes.');
      },
    },
  },
});
