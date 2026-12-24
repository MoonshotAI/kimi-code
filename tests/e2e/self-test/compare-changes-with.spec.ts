import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('compareChangesWith', {
  positive: {
    'accepts a branch and turns down a name that does not exist': {
      git: {},
      workspace: { 'README.md': '# Demo\nOld intro line.\n' },
      run: async ({ product, model, workspace }) => {
        model.script(say('Ready.'));
        await product.send('Are you ready?');
        await product.waitIdle();
        await workspace.git(['branch', 'older']);
        await workspace.write('README.md', '# Demo\nNew intro line.\nSecond line.\n');
        await product.expectGitChanges({ 'README.md': { status: 'modified', added: ['New intro line.', 'Second line.'], removed: ['Old intro line.'] } });
        await product.selectChangesScope('branch');
        await product.compareChangesWith('nowhere', 'not found');
        await product.compareChangesWith('older', 'found');
      },
    },
  },
  negative: {
    'fails when the answer is the other one, and outside the branch scope': {
      git: {},
      workspace: { 'README.md': '# Demo\nOld intro line.\n' },
      run: async ({ product, model, workspace }) => {
        model.script(say('Ready.'));
        await product.send('Are you ready?');
        await product.waitIdle();
        await workspace.git(['branch', 'older']);
        await workspace.write('README.md', '# Demo\nNew intro line.\nSecond line.\n');
        await product.expectGitChanges({ 'README.md': { status: 'modified', added: ['New intro line.', 'Second line.'], removed: ['Old intro line.'] } });
        await expect(product.compareChangesWith('older', 'found')).rejects.toThrow('needs the branch scope');
        await product.selectChangesScope('branch');
        await expect(product.compareChangesWith('older', 'not found')).rejects.toThrow('says it is found');
      },
    },
  },
});
