import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('glanceAtSessions', {
  positive: {
    'opens the session list, leaves it with Esc and finds the conversation unchanged': {
      run: async ({ product, model }) => {
        model.script(say('Hello.'));
        await product.send('Hi.');
        await product.waitIdle();
        await product.glanceAtSessions();
        expect(model.requests('main')).toHaveLength(1);
      },
    },
  },
  negative: {
    'fails while the input box holds text': {
      run: async ({ product, model }) => {
        model.script(say('Hello.'));
        await product.send('Hi.');
        await product.waitIdle();
        await product.recallPrevious();
        await expect(product.glanceAtSessions()).rejects.toThrow('needs an empty input box');
        await product.expectComposer('Hi.');
      },
    },
  },
});
