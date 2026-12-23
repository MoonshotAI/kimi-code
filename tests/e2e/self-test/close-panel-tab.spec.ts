import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('closePanelTab', {
  positive: {
    'closes only that tab': {
      workspace: { 'alpha.txt': 'one\n', 'beta.txt': 'two\n' },
      run: async ({ product, model }) => {
        model.script(say('See [alpha](alpha.txt) and [beta](beta.txt).'));
        await product.send('Where are they?');
        await product.waitIdle();
        await product.openLinkedFile('alpha', 'one');
        await product.openLinkedFile('beta', 'two');
        await product.closePanelTab('alpha.txt');
        await product.expectPanelTabs(['beta.txt'], 'beta.txt');
        await product.expectReply('See alpha and beta.');
      },
    },
  },
  negative: {
    'fails when no tab has that title': {
      workspace: { 'alpha.txt': 'one\n', 'beta.txt': 'two\n' },
      run: async ({ product, model }) => {
        model.script(say('See [alpha](alpha.txt) and [beta](beta.txt).'));
        await product.send('Where are they?');
        await product.waitIdle();
        await product.openLinkedFile('alpha', 'one');
        await expect(product.closePanelTab('beta.txt')).rejects.toThrow('found 0 panel tabs');
        await product.expectReply('See alpha and beta.');
      },
    },
  },
});
