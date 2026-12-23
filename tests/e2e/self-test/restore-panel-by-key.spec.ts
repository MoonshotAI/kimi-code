import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('restorePanelByKey', {
  positive: {
    'puts the panel back beside the conversation': {
      workspace: { 'alpha.txt': 'one\n', 'beta.txt': 'two\n' },
      run: async ({ product, model }) => {
        model.script(say('See [alpha](alpha.txt) and [beta](beta.txt).'));
        await product.send('Where are they?');
        await product.waitIdle();
        await product.openLinkedFile('alpha', 'one');
        await product.expandPanel();
        await product.restorePanelByKey();
        await product.expectPanelTabs(['alpha.txt'], 'alpha.txt');
        await product.expectReply('See alpha and beta.');
      },
    },
  },
  negative: {
    'fails when the panel is not expanded': {
      workspace: { 'alpha.txt': 'one\n', 'beta.txt': 'two\n' },
      run: async ({ product, model }) => {
        model.script(say('See [alpha](alpha.txt) and [beta](beta.txt).'));
        await product.send('Where are they?');
        await product.waitIdle();
        await product.openLinkedFile('alpha', 'one');
        await expect(product.restorePanelByKey()).rejects.toThrow('needs an expanded panel');
        await product.expectReply('See alpha and beta.');
      },
    },
  },
});
