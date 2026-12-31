import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('expectSessionListView', {
  positive: {
    'accepts the list the user chose': {
      run: async ({ product, model }) => {
        model.script(say('Ready.'));
        await product.send('First errand');
        await product.waitIdle();
        await product.expectSessionListView('grouped');
        await product.setSessionListView('flat');
        await product.expectSessionListView('flat');
        await product.expectReply('Ready.');
      },
    },
  },
  negative: {
    'fails when the list looks another way': {
      run: async ({ product, model }) => {
        model.script(say('Ready.'));
        await product.send('First errand');
        await product.waitIdle();
        await expect(product.expectSessionListView('flat')).rejects.toThrow('the session list to be flat');
        await product.expectReply('Ready.');
      },
    },
  },
});
