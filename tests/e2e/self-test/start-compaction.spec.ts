import { held, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const SUMMARY = 'Summary: the user asked a first question.';

selfTest('startCompaction', {
  positive: {
    'returns while the summary is still being written, and leaves the product busy until it is done': {
      run: async ({ product, model }) => {
        model.script(say('The first answer.'), say('The second answer.'));
        model.lane('compaction').script(held('summing up', say(SUMMARY)));
        await product.send('Ask the first question.');
        await product.waitIdle();
        await product.startCompaction();
        await model.hold('summing up').reached();
        expect(model.requests('compaction').map((request) => request.state)).toEqual(['held']);
        await expect(product.compact()).rejects.toThrow('needs an idle product');
        model.hold('summing up').release();
        await product.waitIdle();
        await product.send('Ask the second question.');
        await product.waitIdle();
        await product.expectReply('The second answer.');
        expect(model.requests('compaction')).toHaveLength(1);
        expect(model.requests('main')[1]?.texts('user').some((text) => text.includes(SUMMARY))).toBe(true);
      },
    },
  },
  negative: {
    'fails while a turn is running': {
      run: async ({ product, model }) => {
        model.script(held('busy', say('Finished before any compaction.'), 1));
        await product.send('Take your time.');
        await model.hold('busy').reached();
        await expect(product.startCompaction()).rejects.toThrow('needs an idle product');
        model.hold('busy').release();
        await product.waitIdle();
        await product.expectReply('Finished before any compaction.');
        expect(model.requests('compaction')).toHaveLength(0);
      },
    },
  },
});
