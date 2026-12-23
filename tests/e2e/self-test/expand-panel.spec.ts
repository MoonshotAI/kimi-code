import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('expandPanel', {
  positive: {
    'covers the conversation until the panel is put back': {
      workspace: { 'alpha.txt': 'one\n', 'beta.txt': 'two\n' },
      run: async ({ product, model }) => {
        model.script(say('See [alpha](alpha.txt) and [beta](beta.txt).'));
        await product.send('Where are they?');
        await product.waitIdle();
        await product.openLinkedFile('alpha', 'one');
        await product.expandPanel();
        await product.restorePanelByKey();
        await product.expectReply('See alpha and beta.');
      },
    },
  },
  negative: {
    'fails when no panel is open': {
      workspace: { 'alpha.txt': 'one\n', 'beta.txt': 'two\n' },
      run: async ({ product, model }) => {
        model.script(say('See [alpha](alpha.txt) and [beta](beta.txt).'));
        await product.send('Where are they?');
        await product.waitIdle();
        await expect(product.expandPanel()).rejects.toThrow('expandPanel() could not press Expand panel');
        await product.expectReply('See alpha and beta.');
      },
    },
  },
});
