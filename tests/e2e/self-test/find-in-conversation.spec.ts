import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('findInConversation', {
  positive: {
    'visits every match and steps back through them': {
      run: async ({ product, model }) => {
        model.script(say('A red kite.'), say('A blue kite.'), say('A green kite.'));
        await product.send('First errand');
        await product.waitIdle();
        await product.send('Second errand');
        await product.waitIdle();
        await product.send('Third errand');
        await product.waitIdle();
        await product.findInConversation('kite', ['A red kite.', 'A blue kite.', 'A green kite.']);
        await product.expectReply('A green kite.');
      },
    },
  },
  negative: {
    'fails when the conversation holds another number of matches': {
      run: async ({ product, model }) => {
        model.script(say('A red kite.'));
        await product.send('First errand');
        await product.waitIdle();
        await expect(product.findInConversation('kite', ['A red kite.', 'A blue kite.'])).rejects.toThrow('one of 2 matches');
        await product.expectReply('A red kite.');
      },
    },
  },
});
