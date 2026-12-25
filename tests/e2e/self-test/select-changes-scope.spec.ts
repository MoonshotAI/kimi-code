import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const WORKSPACE = { 'README.md': '# Demo\nOld intro line.\n' };
const EDITED = { 'README.md': { status: 'modified', added: ['New intro line.'], removed: ['Old intro line.'] } } as const;

selfTest('selectChangesScope', {
  positive: {
    'moves the Changes view between the staged, unstaged and uncommitted changes': {
      git: {},
      workspace: WORKSPACE,
      run: async ({ product, model, workspace }) => {
        model.script(say('Ready.'));
        await product.send('Are you ready?');
        await product.waitIdle();
        await workspace.write('README.md', '# Demo\nNew intro line.\n');
        await workspace.git(['add', '-A']);
        await workspace.write('notes.txt', 'external note\n');
        const notes = { 'notes.txt': { status: 'added', added: ['external note'] } } as const;
        await product.expectGitChanges({ ...EDITED, ...notes });
        await product.selectChangesScope('staged');
        await product.expectGitChanges(EDITED);
        await product.selectChangesScope('unstaged');
        await product.expectGitChanges(notes);
        await product.selectChangesScope('uncommitted');
        await product.expectGitChanges({ ...EDITED, ...notes });
      },
    },
  },
  negative: {
    'leaves the other scope on screen, so the list of the previous scope no longer matches': {
      git: {},
      workspace: WORKSPACE,
      run: async ({ product, model, workspace }) => {
        model.script(say('Ready.'));
        await product.send('Are you ready?');
        await product.waitIdle();
        await workspace.write('README.md', '# Demo\nNew intro line.\n');
        await product.expectGitChanges(EDITED);
        await product.selectChangesScope('staged');
        await expect(product.expectGitChanges(EDITED)).rejects.toThrow('but it shows "0 files"');
      },
    },
  },
});
