import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('setSessionListView', {
  positive: {
    'switches to the flat list and back': {
      run: async ({ product, model }) => {
        model.script(say('Ready.'));
        await product.send('First errand');
        await product.waitIdle();
        await product.setSessionListView('flat');
        await product.setSessionListView('grouped');
        await product.expectReply('Ready.');
      },
    },
  },
  negative: {
    'fails when the list already looks that way': {
      run: async ({ product, model }) => {
        model.script(say('Ready.'));
        await product.send('First errand');
        await product.waitIdle();
        await expect(product.setSessionListView('grouped')).rejects.toThrow('already grouped');
        await product.expectReply('Ready.');
      },
    },
  },
});
