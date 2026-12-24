import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('startChangesComment', {
  positive: {
    'opens a comment box under the line': {
      git: {},
      workspace: { 'README.md': '# Demo\nOld intro line.\n' },
      run: async ({ product, model, workspace }) => {
        model.script(say('Ready.'));
        await product.send('Are you ready?');
        await product.waitIdle();
        await workspace.write('README.md', '# Demo\nNew intro line.\n');
        await product.expectGitChanges({ 'README.md': { status: 'modified', added: ['New intro line.'], removed: ['Old intro line.'] } });
        await product.startChangesComment('README.md', 'New intro line.', 'Too short');
        await product.expectChangesComment('Too short', { path: 'README.md', line: 'New intro line.' });
      },
    },
  },
  negative: {
    'fails for a line that is not in the diff': {
      git: {},
      workspace: { 'README.md': '# Demo\nOld intro line.\n' },
      run: async ({ product, model, workspace }) => {
        model.script(say('Ready.'));
        await product.send('Are you ready?');
        await product.waitIdle();
        await workspace.write('README.md', '# Demo\nNew intro line.\n');
        await product.expectGitChanges({ 'README.md': { status: 'modified', added: ['New intro line.'], removed: ['Old intro line.'] } });
        await expect(product.startChangesComment('README.md', { from: 'New intro line.', to: 'Another line.' }, 'Too short')).rejects.toThrow('found no line "Another line."');
        await expect(product.startChangesComment('README.md', 'Another line.', 'Too short')).rejects.toThrow('found no line "Another line."');
      },
    },
  },
});
