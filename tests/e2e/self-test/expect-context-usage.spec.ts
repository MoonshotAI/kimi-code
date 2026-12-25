import { say } from '@moonshot-ai/testkit/model';

import { expect, reportedContext, selfTest } from '../support/scenario';

selfTest('expectContextUsage', {
  positive: {
    'sees the tokens the model reported for the latest reply': {
      run: async ({ product, model }) => {
        model.script(say('Ready.'), say('Still ready.'));
        await product.send('Are you ready?');
        await product.waitIdle();
        await product.send('And now?');
        await product.waitIdle();
        await product.expectContextUsage(reportedContext(model.requests('main').at(-1)));
      },
    },
  },
  negative: {
    'fails when the shown usage is not what the model reported': {
      run: async ({ product, model }) => {
        model.script(say('Ready.'));
        await product.send('Are you ready?');
        await product.waitIdle();
        await product.expectReply('Ready.');
        await expect(product.expectContextUsage(reportedContext(model.requests('main').at(-1)) * 2)).rejects.toThrow('expectContextUsage() wanted');
      },
    },
  },
});
