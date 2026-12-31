import { held, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('forkAfter', {
  positive: {
    'opens a fork that ends with the reply the user forked from': {
      run: async ({ product, model }) => {
        model.script(say('The first answer.'), say('The second answer.'), say('Answered in the fork.'));
        await product.send('Ask the first question.');
        await product.waitIdle();
        await product.send('Ask the second question.');
        await product.waitIdle();
        await product.forkAfter('The first answer.');
        await expect(product.expectTranscript('The second answer.')).rejects.toThrow('did not find');
        await product.send('Ask in the fork.');
        await product.waitIdle();
        await product.expectReply('Answered in the fork.');
        expect(model.requests('main')[2]?.texts('assistant')).toEqual(['The first answer.']);
      },
    },
  },
  negative: {
    'fails for a reply the conversation does not have, and leaves the session open': {
      run: async ({ product, model }) => {
        model.script(say('The first answer.'));
        await product.send('Ask the first question.');
        await product.waitIdle();
        await expect(product.forkAfter('The second answer.')).rejects.toThrow('found it 0 times');
        await product.expectSessions(['Ask the first question.']);
        await product.expectReply('The first answer.');
      },
    },
    'fails while a turn is running': {
      run: async ({ product, model }) => {
        model.script(say('The first answer.'), held('busy', say('Finished before any fork.'), 1));
        await product.send('Ask the first question.');
        await product.waitIdle();
        await product.send('Take your time.');
        await model.hold('busy').reached();
        await expect(product.forkAfter('The first answer.')).rejects.toThrow('needs an idle product');
        model.hold('busy').release();
        await product.waitIdle();
        await product.expectReply('Finished before any fork.');
      },
    },
  },
});
