import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('switchPanelTab', {
  positive: {
    'brings the tab forward': {
      workspace: { 'alpha.txt': 'one\n', 'beta.txt': 'two\n' },
      run: async ({ product, model }) => {
        model.script(say('See [alpha](alpha.txt) and [beta](beta.txt).'));
        await product.send('Where are they?');
        await product.waitIdle();
        await product.openLinkedFile('alpha', 'one');
        await product.openLinkedFile('beta', 'two');
        await product.switchPanelTab('alpha.txt', 'one');
        await product.expectPanelTabs(['alpha.txt', 'beta.txt'], 'alpha.txt');
        await product.expectReply('See alpha and beta.');
      },
    },
  },
  negative: {
    'fails when the tab shows something else': {
      workspace: { 'alpha.txt': 'one\n', 'beta.txt': 'two\n' },
      run: async ({ product, model }) => {
        model.script(say('See [alpha](alpha.txt) and [beta](beta.txt).'));
        await product.send('Where are they?');
        await product.waitIdle();
        await product.openLinkedFile('alpha', 'one');
        await product.openLinkedFile('beta', 'two');
        await expect(product.switchPanelTab('alpha.txt', 'two')).rejects.toThrow('the open file to show the line "two"');
        await product.expectReply('See alpha and beta.');
      },
    },
  },
});
