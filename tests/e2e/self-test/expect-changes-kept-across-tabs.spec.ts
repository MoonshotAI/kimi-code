import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('expectChangesKeptAcrossTabs', {
  positive: {
    'finds the view as it was': {
      git: {},
      workspace: { 'README.md': '# Demo\nOld intro line.\n' },
      run: async ({ product, model, workspace }) => {
        model.script(say('Ready.'));
        await product.send('Are you ready?');
        await product.waitIdle();
        await workspace.write('README.md', '# Demo\nNew intro line.\nSecond line.\n');
        await product.expectGitChanges({ 'README.md': { status: 'modified', added: ['New intro line.', 'Second line.'], removed: ['Old intro line.'] } });
        await product.expectChangesKeptAcrossTabs('README.md');
      },
    },
  },
  negative: {
    'fails for a file the view does not list': {
      git: {},
      workspace: { 'README.md': '# Demo\nOld intro line.\n' },
      run: async ({ product, model, workspace }) => {
        model.script(say('Ready.'));
        await product.send('Are you ready?');
        await product.waitIdle();
        await workspace.write('README.md', '# Demo\nNew intro line.\nSecond line.\n');
        await product.expectGitChanges({ 'README.md': { status: 'modified', added: ['New intro line.', 'Second line.'], removed: ['Old intro line.'] } });
        await expect(product.expectChangesKeptAcrossTabs('missing.md')).rejects.toThrow('found no "missing.md"');
      },
    },
  },
});
