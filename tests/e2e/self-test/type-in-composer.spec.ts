import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('typeInComposer', {
  positive: {
    'types at the cursor, starts new lines, and leaves the draft unsent': {
      run: async ({ product, model }) => {
        await product.typeInComposer('Sort the bolts.\nThen the nuts.');
        await product.expectComposer('Sort the bolts.\nThen the nuts.');
        await product.typeInComposer(' Slowly.');
        await product.expectComposer('Sort the bolts.\nThen the nuts. Slowly.');
        expect(model.requests('main')).toHaveLength(0);
      },
    },
    'hands over a draft that submit sends right after the last key': {
      run: async ({ product, model }) => {
        model.script(say('Sorted.'));
        await product.typeInComposer('Sort the bolts.');
        await product.submit('Sort the bolts.');
        await product.waitIdle();
        await product.expectReply('Sorted.');
        expect(model.requests('main')[0]?.userTextsSinceReply).toEqual(['Sort the bolts.']);
      },
    },
  },
  negative: {
    'refuses text that opens a menu or wraps to another row': {
      run: async ({ product }) => {
        await expect(product.typeInComposer('/help')).rejects.toThrow('cannot type a leading "!"');
        await expect(product.typeInComposer('See @src')).rejects.toThrow('cannot type a leading "!"');
        await expect(product.typeInComposer('One\n\nThree')).rejects.toThrow('none is empty');
        await expect(product.typeInComposer('wide '.repeat(40))).rejects.toThrow('is too long for it');
        await product.expectComposer('');
      },
    },
  },
});
