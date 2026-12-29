import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('sendPasted', {
  positive: {
    'sends the pasted lines and the question as one message': {
      run: async ({ product, model }) => {
        model.script(say('Ready.'));
        await product.sendPasted('first line\n  second line', 'What is this?');
        await product.waitIdle();
        await product.expectReply('Ready.');
        expect(model.requests('main')[0]?.userTextsSinceReply).toEqual(['first line\n  second line\nWhat is this?']);
      },
    },
  },
  negative: {
    'refuses a single line, which send() types': {
      run: async ({ product, model }) => {
        model.script(say('Ready.'));
        await product.send('First errand');
        await product.waitIdle();
        await expect(product.sendPasted('only one line', 'What is this?')).rejects.toThrow('takes several lines');
        await product.expectReply('Ready.');
      },
    },
  },
});
