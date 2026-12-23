import { held, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('discardDraft', {
  positive: {
    'empties the input box without stopping the running turn': {
      run: async ({ product, model }) => {
        model.script(held('first', say(['Working on the ', 'first answer.']), 1));
        await product.send('Start the first answer.');
        await model.hold('first').reached();
        await product.discardDraft('Never mind.');
        await product.expectComposer('');
        model.hold('first').release();
        await product.waitIdle();
        await product.expectReply('Working on the first answer.');
        expect(model.requests('main').map((request) => request.state)).toEqual(['finished']);
      },
    },
    'empties the input box of an idle product': {
      run: async ({ product, model }) => {
        await product.discardDraft('Never mind.');
        await product.expectComposer('');
        model.script(say('Hello.'));
        await product.send('Hi.');
        await product.waitIdle();
        await product.expectReply('Hello.');
        expect(model.requests('main')[0]?.userTextsSinceReply).toEqual(['Hi.']);
      },
    },
  },
  negative: {
    'refuses a draft the product would read as a command': {
      run: async ({ product, model }) => {
        await expect(product.discardDraft('/help')).rejects.toThrow('slash command');
        await product.expectComposer('');
        expect(model.requests('main')).toHaveLength(0);
      },
    },
  },
});
