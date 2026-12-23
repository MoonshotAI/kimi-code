import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('newSessionByKey', {
  positive: {
    'leaves the conversation for an empty one': {
      run: async ({ product, model }) => {
        model.script(say('Ready.'), say('Set.'));
        await product.send('First errand');
        await product.waitIdle();
        await product.expectReply('Ready.');
        await product.newSessionByKey();
        await product.expectAbsent('Ready.');
        await product.send('Second errand');
        await product.waitIdle();
        await product.expectReply('Set.');
        expect(model.requests('main')[1]?.texts('assistant')).toEqual([]);
      },
    },
  },
  negative: {
    'fails when there is no conversation to leave': {
      run: async ({ product, model }) => {
        await expect(product.newSessionByKey()).rejects.toThrow('already empty');
        model.script(say('Ready.'));
        await product.send('First errand');
        await product.waitIdle();
        await product.expectReply('Ready.');
      },
    },
  },
});
