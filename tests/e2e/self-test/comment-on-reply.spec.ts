import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('commentOnReply', {
  positive: {
    'comments on one word of a two-paragraph answer': {
      run: async ({ product, model }) => {
        model.script(say('Cedar\n\nPine'), say('Evergreen.'));
        await product.send('List two trees.');
        await product.waitIdle();
        await product.commentOnReply('Cedar', 'What kind?');
        await product.waitIdle();
        await product.expectReply('Evergreen.');
        const sent = model.requests('main')[1]?.userTextsSinceReply.join('\n');
        expect(sent).toContain('Cedar');
        expect(sent).toContain('What kind?');
      },
    },
  },
  negative: {
    'does not comment on the same word in a user message': {
      run: async ({ product, model }) => {
        model.script(say('Another tree.'));
        await product.send('Birch');
        await product.waitIdle();
        await expect(product.commentOnReply('Birch', 'Why?')).rejects.toThrow('one matching reply');
        await product.expectReply('Another tree.');
        expect(model.requests('main')).toHaveLength(1);
      },
    },
  },
});
