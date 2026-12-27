import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('expectPinnedOrder', {
  positive: {
    'reads the pinned sessions from top to bottom': {
      run: async ({ product, model }) => {
        model.script(say('Ready.'), say('Set.'));
        await product.send('First errand');
        await product.waitIdle();
        await product.pinSession();
        await product.newSession();
        await product.send('Second errand');
        await product.waitIdle();
        await product.pinSession();
        await product.expectPinnedOrder(['First errand', 'Second errand']);
        await product.expectReply('Set.');
      },
    },
  },
  negative: {
    'fails when the order is another one': {
      run: async ({ product, model }) => {
        model.script(say('Ready.'), say('Set.'));
        await product.send('First errand');
        await product.waitIdle();
        await product.pinSession();
        await product.newSession();
        await product.send('Second errand');
        await product.waitIdle();
        await product.pinSession();
        await expect(product.expectPinnedOrder(['Second errand', 'First errand'])).rejects.toThrow('but it lists ["First errand","Second errand"]');
        await product.expectReply('Set.');
      },
    },
  },
});
