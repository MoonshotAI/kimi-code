import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('foldProject', {
  positive: {
    'folds the project and keeps the open conversation': {
      run: async ({ product, model }) => {
        model.script(say('Ready.'));
        await product.send('First errand');
        await product.waitIdle();
        await product.foldProject('workspace');
        await product.expectProjectFolded('workspace', true);
        await product.expectReply('Ready.');
      },
    },
  },
  negative: {
    'fails when the project is already folded': {
      run: async ({ product, model }) => {
        model.script(say('Ready.'));
        await product.send('First errand');
        await product.waitIdle();
        await product.foldProject('workspace');
        await expect(product.foldProject('workspace')).rejects.toThrow('open with its sessions listed');
        await product.expectReply('Ready.');
      },
    },
  },
});
