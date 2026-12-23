import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('renameListedSession', {
  positive: {
    'renames the session the user double-clicks': {
      run: async ({ product, model }) => {
        model.script(say('Ready.'), say('Set.'));
        await product.send('First errand');
        await product.waitIdle();
        await product.newSession();
        await product.send('Second errand');
        await product.waitIdle();
        await product.renameListedSession('First errand', 'Groceries');
        await product.expectSessions(['Groceries', 'Second errand']);
        await product.expectReply('Ready.');
      },
    },
  },
  negative: {
    'fails when no session has that title': {
      run: async ({ product, model }) => {
        model.script(say('Ready.'));
        await product.send('First errand');
        await product.waitIdle();
        await expect(product.renameListedSession('Another errand', 'Groceries')).rejects.toThrow('needs one session titled');
        await product.expectReply('Ready.');
      },
    },
  },
});
