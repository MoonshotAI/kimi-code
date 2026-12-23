import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('dragPinnedSession', {
  positive: {
    'moves a pinned session above another': {
      run: async ({ product, model }) => {
        model.script(say('Ready.'), say('Set.'));
        await product.send('First errand');
        await product.waitIdle();
        await product.pinSession();
        await product.newSession();
        await product.send('Second errand');
        await product.waitIdle();
        await product.pinSession();
        await product.dragPinnedSession('Second errand', 'above', 'First errand');
        await product.expectPinnedOrder(['Second errand', 'First errand']);
        await product.expectReply('Set.');
      },
    },
    'moves a pinned session below the last one': {
      run: async ({ product, model }) => {
        model.script(say('Ready.'), say('Set.'));
        await product.send('First errand');
        await product.waitIdle();
        await product.pinSession();
        await product.newSession();
        await product.send('Second errand');
        await product.waitIdle();
        await product.pinSession();
        await product.dragPinnedSession('First errand', 'below', 'Second errand');
        await product.expectPinnedOrder(['Second errand', 'First errand']);
        await product.expectReply('Set.');
      },
    },
  },
  negative: {
    'fails when one of the sessions is not pinned': {
      run: async ({ product, model }) => {
        model.script(say('Ready.'), say('Set.'));
        await product.send('First errand');
        await product.waitIdle();
        await product.newSession();
        await product.send('Second errand');
        await product.waitIdle();
        await expect(product.dragPinnedSession('Second errand', 'above', 'First errand')).rejects.toThrow('needs both sessions pinned');
        await product.expectReply('Set.');
      },
    },
  },
});
