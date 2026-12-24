import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('expectChangesComment', {
  positive: {
    'finds the draft, and the note once its line is gone': {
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
        await workspace.write('README.md', '# Demo\nNewer intro line.\n');
        await product.expectChangesComment('Too short', 'line gone');
      },
    },
  },
  negative: {
    'fails without a draft, for another text, another line or a line that is still there': {
      git: {},
      workspace: { 'README.md': '# Demo\nOld intro line.\n' },
      run: async ({ product, model, workspace }) => {
        model.script(say('Ready.'));
        await product.send('Are you ready?');
        await product.waitIdle();
        await workspace.write('README.md', '# Demo\nNew intro line.\n');
        await product.expectGitChanges({ 'README.md': { status: 'modified', added: ['New intro line.'], removed: ['Old intro line.'] } });
        await expect(product.expectChangesComment('Too short', 'line gone')).rejects.toThrow('shows no comment box');
        await product.startChangesComment('README.md', 'New intro line.', 'Too short');
        await expect(product.expectChangesComment('Too long', { path: 'README.md', line: 'New intro line.' })).rejects.toThrow('shows "Too short"');
        await expect(product.expectChangesComment('Too short', { path: 'README.md', line: '# Demo' })).rejects.toThrow('under "New intro line."');
        await expect(product.expectChangesComment('Too short', 'line gone')).rejects.toThrow('under "New intro line."');
      },
    },
  },
});
