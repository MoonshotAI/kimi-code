import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('expectProjectFolded', {
  positive: {
    'tells an open project from a folded one': {
      run: async ({ product, model }) => {
        model.script(say('Ready.'));
        await product.send('First errand');
        await product.waitIdle();
        await product.expectProjectFolded('workspace', false);
        await product.foldProject('workspace');
        await product.expectProjectFolded('workspace', true);
        await product.expectReply('Ready.');
      },
    },
  },
  negative: {
    'fails when the sessions are still listed': {
      run: async ({ product, model }) => {
        model.script(say('Ready.'));
        await product.send('First errand');
        await product.waitIdle();
        await expect(product.expectProjectFolded('workspace', true)).rejects.toThrow('folded with its sessions out of sight');
        await product.expectReply('Ready.');
      },
    },
    'fails when the sessions are out of sight': {
      run: async ({ product, model }) => {
        model.script(say('Ready.'));
        await product.send('First errand');
        await product.waitIdle();
        await product.foldProject('workspace');
        await expect(product.expectProjectFolded('workspace', false)).rejects.toThrow('open with its sessions listed');
        await product.expectReply('Ready.');
      },
    },
  },
});
