import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('expectChangesFreshness', {
  positive: {
    'sees the warning come and go': {
      git: {},
      workspace: { 'README.md': '# Demo\nOld intro line.\n' },
      run: async ({ product, model, workspace }) => {
        model.script(say('Ready.'));
        await product.send('Are you ready?');
        await product.waitIdle();
        await workspace.write('README.md', '# Demo\nNew intro line.\n');
        await product.expectGitChanges({ 'README.md': { status: 'modified', added: ['New intro line.'], removed: ['Old intro line.'] } });
        await product.expectChangesFreshness('current');
        await workspace.write('.git/index', 'damaged');
        await product.expectChangesFreshness('outdated');
        await workspace.git(['read-tree', 'HEAD']);
        await product.expectChangesFreshness('current');
      },
    },
  },
  negative: {
    'fails when the view is in the other state': {
      git: {},
      workspace: { 'README.md': '# Demo\nOld intro line.\n' },
      run: async ({ product, model, workspace }) => {
        model.script(say('Ready.'));
        await product.send('Are you ready?');
        await product.waitIdle();
        await workspace.write('README.md', '# Demo\nNew intro line.\n');
        await product.expectGitChanges({ 'README.md': { status: 'modified', added: ['New intro line.'], removed: ['Old intro line.'] } });
        await expect(product.expectChangesFreshness('outdated')).rejects.toThrow('shows no warning');
        await workspace.write('.git/index', 'damaged');
        await product.expectChangesFreshness('outdated');
        await expect(product.expectChangesFreshness('current')).rejects.toThrow('still warns');
      },
    },
  },
});
