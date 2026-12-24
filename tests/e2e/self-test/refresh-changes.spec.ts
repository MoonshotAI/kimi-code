import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('refreshChanges', {
  positive: {
    'tells a refresh that worked from one that failed': {
      git: {},
      workspace: { 'README.md': '# Demo\nOld intro line.\n' },
      run: async ({ product, model, workspace }) => {
        model.script(say('Ready.'));
        await product.send('Are you ready?');
        await product.waitIdle();
        await workspace.write('README.md', '# Demo\nNew intro line.\n');
        await product.expectGitChanges({ 'README.md': { status: 'modified', added: ['New intro line.'], removed: ['Old intro line.'] } });
        await product.refreshChanges('current');
        await workspace.write('.git/index', 'damaged');
        await product.refreshChanges('outdated');
      },
    },
  },
  negative: {
    'fails when the refresh ends the other way': {
      git: {},
      workspace: { 'README.md': '# Demo\nOld intro line.\n' },
      run: async ({ product, model, workspace }) => {
        model.script(say('Ready.'));
        await product.send('Are you ready?');
        await product.waitIdle();
        await workspace.write('README.md', '# Demo\nNew intro line.\n');
        await product.expectGitChanges({ 'README.md': { status: 'modified', added: ['New intro line.'], removed: ['Old intro line.'] } });
        await expect(product.refreshChanges('outdated')).rejects.toThrow('wanted the refresh to end outdated, but it ended current');
        await workspace.write('.git/index', 'damaged');
        await expect(product.refreshChanges('current')).rejects.toThrow('wanted the refresh to end current, but it ended outdated');
      },
    },
  },
});
