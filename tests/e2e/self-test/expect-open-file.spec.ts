import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('expectOpenFile', {
  positive: {
    'finds a line of the open file': {
      workspace: { 'alpha.txt': 'one\n', 'beta.txt': 'two\n' },
      run: async ({ product, model }) => {
        model.script(say('See [alpha](alpha.txt) and [beta](beta.txt).'));
        await product.send('Where are they?');
        await product.waitIdle();
        await product.openLinkedFile('alpha', 'one');
        await product.expectOpenFile('one');
        await product.expectReply('See alpha and beta.');
      },
    },
  },
  negative: {
    'fails when the open file lacks the line': {
      workspace: { 'alpha.txt': 'one\n', 'beta.txt': 'two\n' },
      run: async ({ product, model }) => {
        model.script(say('See [alpha](alpha.txt) and [beta](beta.txt).'));
        await product.send('Where are they?');
        await product.waitIdle();
        await product.openLinkedFile('alpha', 'one');
        await expect(product.expectOpenFile('two')).rejects.toThrow('the open file to show the line "two"');
        await product.expectReply('See alpha and beta.');
      },
    },
  },
});
