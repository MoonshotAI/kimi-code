import { edit, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('usePermissionShortcut', {
  positive: {
    'confirms the highlighted mode without moving the selection': {
      workspace: { 'draft.txt': 'one\n' },
      run: async ({ product, model, workspace }) => {
        await product.usePermissionShortcut('auto', 'confirm');
        model.script(edit({ path: 'draft.txt', old_string: 'one', new_string: 'two' }), say('Changed.'));
        await product.send('Change the draft.');
        await product.waitIdle();
        await product.expectReply('Changed.');
        await workspace.expectFile('draft.txt', 'two\n');
      },
    },
  },
  negative: {
    'rejects a shortcut for the already active mode and closes the picker': {
      run: async ({ product, model }) => {
        await product.setPermissionMode('yolo');
        await expect(product.usePermissionShortcut('yolo', 'confirm')).rejects.toThrow('already has Ask When Needed active');
        model.script(say('Ready.'));
        await product.send('Are you still there?');
        await product.waitIdle();
        await product.expectReply('Ready.');
      },
    },
  },
});
