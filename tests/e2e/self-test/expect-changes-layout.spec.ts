import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const WORKSPACE = { 'README.md': '# Demo\nOld intro line.\n' };

selfTest('expectChangesLayout', {
  positive: {
    'passes for a narrow and a wide panel with an open diff': {
      git: {},
      workspace: WORKSPACE,
      run: async ({ product, model, workspace }) => {
        model.script(say('Ready.'));
        await product.send('Are you ready?');
        await product.waitIdle();
        await workspace.write('README.md', '# Demo\nNew intro line.\n');
        await product.expectGitChanges({ 'README.md': { status: 'modified', added: ['New intro line.'], removed: ['Old intro line.'] } });
        await product.expectChangesLayout('narrow');
        await product.expectChangesLayout('wide');
      },
    },
  },
  negative: {
    'fails for a clean working tree, which has no diff to lay out': {
      git: {},
      workspace: WORKSPACE,
      run: async ({ product, model }) => {
        model.script(say('Ready.'));
        await product.send('Are you ready?');
        await product.waitIdle();
        await product.expectGitChanges({});
        await expect(product.expectChangesLayout('narrow')).rejects.toThrow('needs a changed file with an open diff');
      },
    },
  },
});
