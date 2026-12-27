import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('searchTreeFile', {
  positive: {
    'opens a file found by a few letters': {
      workspace: { 'alpha.txt': 'one\n', 'beta.txt': 'two\n' },
      run: async ({ product, model }) => {
        model.script(say('Ready.'));
        await product.send('First errand');
        await product.waitIdle();
        await product.searchTreeFile('bet', 'beta.txt', 'two');
        await product.expectReply('Ready.');
      },
    },
  },
  negative: {
    'fails when the search does not list the file': {
      workspace: { 'alpha.txt': 'one\n', 'beta.txt': 'two\n' },
      run: async ({ product, model }) => {
        model.script(say('Ready.'));
        await product.send('First errand');
        await product.waitIdle();
        await expect(product.searchTreeFile('alp', 'beta.txt', 'two')).rejects.toThrow('could not press the result beta.txt');
        await product.expectReply('Ready.');
      },
    },
  },
});
