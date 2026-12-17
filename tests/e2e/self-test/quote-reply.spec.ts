import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('quoteReply', {
  positive: {
    'selects one word of a two-paragraph answer': {
      run: async ({ product, model }) => {
        model.script(say('Cedar\n\nPine'), say('Evergreen.'));
        await product.send('List two trees.');
        await product.waitIdle();
        await product.quoteReply('Cedar', 'What kind?');
        await product.waitIdle();
        await product.expectReply('Evergreen.');
        expect(model.requests('main')[1]?.userTextsSinceReply.join('\n')).toContain('Cedar');
      },
    },
  },
  negative: {
    'does not select the same word in a user message': {
      run: async ({ product, model }) => {
        model.script(say('Another tree.'));
        await product.send('Birch');
        await product.waitIdle();
        await expect(product.quoteReply('Birch', 'Why?')).rejects.toThrow('one matching reply');
        await product.expectReply('Another tree.');
        expect(model.requests('main')).toHaveLength(1);
      },
    },
  },
});
