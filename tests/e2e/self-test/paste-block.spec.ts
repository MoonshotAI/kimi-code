import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const ROWS = Array.from({ length: 15 }, (_, index) => `row ${index + 1}`).join('\n');

selfTest('pasteBlock', {
  positive: {
    'folds many lines and lets submit send them in full': {
      run: async ({ product, model }) => {
        model.script(say('Fifteen rows.'));
        await product.pasteBlock(ROWS);
        await product.expectComposer('[paste #1 +15 lines]');
        await product.submit(ROWS);
        await product.waitIdle();
        await product.expectReply('Fifteen rows.');
        expect(model.requests('main')[0]?.userTextsSinceReply).toEqual([ROWS]);
      },
    },
  },
  negative: {
    'fails when the paste is too short to fold': {
      run: async ({ product, model }) => {
        await expect(product.pasteBlock('row 1\nrow 2')).rejects.toThrow('did not fold them into a placeholder');
        await product.expectComposer('row 1\nrow 2');
        expect(model.requests('main')).toHaveLength(0);
      },
    },
    'does not let submit take other text for the folded paste': {
      run: async ({ product, model }) => {
        await product.pasteBlock(ROWS);
        await expect(product.submit(ROWS.replace('row 7', 'row 77'))).rejects.toThrow('submit() expected the input box to hold');
        await product.expectComposer('[paste #1 +15 lines]');
        expect(model.requests('main')).toHaveLength(0);
      },
    },
  },
});
