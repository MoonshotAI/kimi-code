import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('setProjectPinned', {
  positive: {
    'moves the project to the pinned section and back without changing the open reply': {
      run: async ({ product, model }) => {
        model.script(say('Three trails.'));
        await product.send('Count the trails');
        await product.waitIdle();
        await product.setProjectPinned('workspace', true);
        await product.setProjectPinned('workspace', false);
        await product.expectReply('Three trails.');
      },
    },
  },
  negative: {
    'refuses to unpin a project that is not pinned': {
      run: async ({ product, model }) => {
        model.script(say('No trips yet.'));
        await product.send('Check the calendar');
        await product.waitIdle();
        await expect(product.setProjectPinned('workspace', false)).rejects.toThrow('already unpinned');
        await product.setProjectPinned('workspace', true);
        await product.expectReply('No trips yet.');
      },
    },
  },
});
