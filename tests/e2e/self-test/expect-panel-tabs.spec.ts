import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('expectPanelTabs', {
  positive: {
    'tells an empty panel from the tabs in it': {
      workspace: { 'alpha.txt': 'one\n', 'beta.txt': 'two\n' },
      run: async ({ product, model }) => {
        model.script(say('See [alpha](alpha.txt) and [beta](beta.txt).'));
        await product.send('Where are they?');
        await product.waitIdle();
        await product.expectPanelTabs([]);
        await product.openLinkedFile('alpha', 'one');
        await product.expectPanelTabs(['alpha.txt'], 'alpha.txt');
        await product.expectReply('See alpha and beta.');
      },
    },
  },
  negative: {
    'fails when another tab is in front': {
      workspace: { 'alpha.txt': 'one\n', 'beta.txt': 'two\n' },
      run: async ({ product, model }) => {
        model.script(say('See [alpha](alpha.txt) and [beta](beta.txt).'));
        await product.send('Where are they?');
        await product.waitIdle();
        await product.openLinkedFile('alpha', 'one');
        await product.openLinkedFile('beta', 'two');
        await expect(product.expectPanelTabs(['alpha.txt', 'beta.txt'], 'alpha.txt')).rejects.toThrow('with "alpha.txt" in front');
        await product.expectReply('See alpha and beta.');
      },
    },
    'fails when the panel is still open': {
      workspace: { 'alpha.txt': 'one\n', 'beta.txt': 'two\n' },
      run: async ({ product, model }) => {
        model.script(say('See [alpha](alpha.txt) and [beta](beta.txt).'));
        await product.send('Where are they?');
        await product.waitIdle();
        await product.openLinkedFile('alpha', 'one');
        await expect(product.expectPanelTabs([])).rejects.toThrow('wanted no open panel');
        await product.expectReply('See alpha and beta.');
      },
    },
  },
});
