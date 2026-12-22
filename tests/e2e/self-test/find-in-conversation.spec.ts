import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('findInConversation', {
  positive: {
    'visits every match': {
      run: async ({ product, model }) => {
        model.script(say('A red kite.'), say('A blue kite.'));
        await product.send('First errand');
        await product.waitIdle();
        await product.send('Second errand');
        await product.waitIdle();
        await product.findInConversation('kite', ['A red kite.', 'A blue kite.']);
        await product.expectReply('A blue kite.');
      },
    },
  },
  negative: {
    'fails when the conversation holds another number of matches': {
      run: async ({ product, model }) => {
        model.script(say('A red kite.'));
        await product.send('First errand');
        await product.waitIdle();
        await expect(product.findInConversation('kite', ['A red kite.', 'A blue kite.'])).rejects.toThrow('another of 2 matches');
        await product.expectReply('A red kite.');
      },
    },
  },
});
