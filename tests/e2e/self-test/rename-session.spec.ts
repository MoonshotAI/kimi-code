import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('renameSession', {
  positive: {
    'reads each new title from the current session and its entry in the list': {
      run: async ({ product, model }) => {
        model.script(say('It is sunny.'));
        await product.send('Check the weather.');
        await product.waitIdle();
        await product.renameSession('Monday weather');
        await product.renameSession('Tuesday weather');
        await product.expectSessions(['Tuesday weather']);
        expect(model.requests('main')).toHaveLength(1);
      },
    },
  },
  negative: {
    'refuses to append a title command to recalled text': {
      run: async ({ product, model }) => {
        model.script(say('It is raining.'));
        await product.send('Check the forecast.');
        await product.waitIdle();
        await product.recallPrevious();
        await expect(product.renameSession('Unsent')).rejects.toThrow('needs an empty input box');
        await product.expectComposer('Check the forecast.');
      },
    },
  },
});
