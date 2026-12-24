import { say } from '@moonshot-ai/testkit/model';

import { scenario } from '../../support/scenario';

scenario(
  'warns that an open Changes view may be out of date while git fails, never calls it up to date, and recovers by itself',
  {
    onlyOn: ['desktop', 'web'],
    reason: 'Only Desktop and Web have the Changes view of the working tree; the terminal UI and an ACP editor have no view of git changes.',
    git: {},
    workspace: { 'README.md': '# Demo\nOld intro line.\n' },
  },
  async ({ product, model, workspace }) => {
    model.script(say('Ready.'));
    await product.send('Are you ready?');
    await product.waitIdle();
    await workspace.write('README.md', '# Demo\nNew intro line.\n');
    await product.expectGitChanges({ 'README.md': { status: 'modified', added: ['New intro line.'], removed: ['Old intro line.'] } });
    await product.expectChangesFreshness('current');

    await workspace.write('.git/index', 'damaged');
    await product.expectChangesFreshness('outdated');
    await product.refreshChanges('outdated');
    await workspace.write('README.md', '# Demo\nNewer intro line.\n');

    await workspace.git(['read-tree', 'HEAD']);
    await product.expectChangesFreshness('current');
    await product.expectGitChanges({ 'README.md': { status: 'modified', added: ['Newer intro line.'], removed: ['Old intro line.'] } });
    await product.refreshChanges('current');
    await workspace.expectFile('README.md', '# Demo\nNewer intro line.\n');
  },
);
