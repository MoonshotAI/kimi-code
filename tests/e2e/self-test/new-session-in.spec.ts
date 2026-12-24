import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('newSessionIn', {
  positive: {
    'starts an empty conversation in the project': {
      run: async ({ product, model }) => {
        model.script(say('Ready.'), say('Set.'));
        await product.send('First errand');
        await product.waitIdle();
        await product.newSessionIn('workspace');
        await product.send('Second errand');
        await product.waitIdle();
        await product.expectReply('Set.');
        expect(model.requests('main')[1]?.texts('assistant')).toEqual([]);
      },
    },
  },
  negative: {
    'fails when there is no such project': {
      run: async ({ product, model }) => {
        model.script(say('Ready.'));
        await product.send('First errand');
        await product.waitIdle();
        await expect(product.newSessionIn('api')).rejects.toThrow('needs one project named "api"');
        await product.expectReply('Ready.');
      },
    },
  },
});
