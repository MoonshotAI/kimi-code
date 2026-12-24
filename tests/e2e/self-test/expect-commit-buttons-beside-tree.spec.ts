import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('expectCommitButtonsBesideTree', {
  positive: {
    'passes when the file tree leaves the expanded commit card free': {
      git: {},
      workspace: { 'README.md': '# Demo\nOld intro line.\n' },
      run: async ({ product, model, workspace }) => {
        await workspace.write('README.md', '# Demo\nNew intro line.\n');
        await workspace.git(['commit', '-q', '-a', '-m', 'Refresh the intro']);
        model.script(say('Ready.'));
        await product.send('Are you ready?');
        await product.waitIdle();
        await product.expectCommitButtonsBesideTree('Refresh the intro');
      },
    },
  },
  negative: {
    'fails for a commit that is not in the list': {
      git: {},
      workspace: { 'README.md': '# Demo\nOld intro line.\n' },
      run: async ({ product, model, workspace }) => {
        await workspace.write('README.md', '# Demo\nNew intro line.\n');
        await workspace.git(['commit', '-q', '-a', '-m', 'Refresh the intro']);
        model.script(say('Ready.'));
        await product.send('Are you ready?');
        await product.waitIdle();
        await product.expectGitChanges({});
        await expect(product.expectCommitButtonsBesideTree('Another commit')).rejects.toThrow('could not press the commit "Another commit"');
      },
    },
  },
});
