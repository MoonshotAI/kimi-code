import { held, httpError, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const LIMITED = { type: 'rate_limit_reached_error', message: 'Your account reached the organization max RPM: 20, please try again after 2 seconds', retryAfterSeconds: 2 };

selfTest('expectRetrying', {
  positive: {
    'sees the attempt the product makes after a limited request': {
      run: async ({ product, model }) => {
        model.script(httpError(429, LIMITED), held('second request', say('Back on track.')));
        await product.send('Try once more.');
        await product.expectRetrying(2);
        await product.expectRetrying(2, { still: true });
        model.hold('second request').release();
        await product.waitIdle();
        await product.expectReply('Back on track.');
      },
    },
  },
  negative: {
    'fails when the product names another attempt, or does not retry at all': {
      run: async ({ product, model }) => {
        model.script(httpError(429, LIMITED), say('Back on track.'), say('No retry needed.'));
        await product.send('Try once more.');
        await expect(product.expectRetrying(3)).rejects.toThrow('expectRetrying() wanted');
        await product.expectReply('Back on track.');
        await expect(product.expectRetrying(2, { still: true })).rejects.toThrow('the turn ended without it');
        await product.send('Answer straight away.');
        await expect(product.expectRetrying(2)).rejects.toThrow('no retry');
        await product.expectReply('No retry needed.');
      },
    },
  },
});
