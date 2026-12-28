import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('recallNext', {
  positive: {
    'steps forward from the older prompt without sending it': {
      run: async ({ product, model }) => {
        model.script(say('First.'), say('Second.'));
        await product.send('Earlier prompt.');
        await product.waitIdle();
        await product.send('Later prompt.');
        await product.waitIdle();
        await product.recallPrevious();
        await product.recallPrevious();
        await product.expectComposer('Earlier prompt.');
        await product.recallNext();
        await product.expectComposer('Later prompt.');
        expect(model.requests('main')).toHaveLength(2);
      },
    },
  },
  negative: {
    'does not move the cursor when the user has not recalled a prompt': {
      run: async ({ product }) => {
        await expect(product.recallNext()).rejects.toThrow('needs a prompt recalled from the input history');
        await product.expectComposer('');
      },
    },
  },
});
