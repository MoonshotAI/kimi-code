import { say } from '@moonshot-ai/testkit/model';

import { scenario } from '../../support/scenario';

const REASONS = Array.from({ length: 20 }, (_, index) => `Reason ${index + 1} for the change.`).join('\n');

scenario(
  'keeps the buttons of an expanded commit card clear of the file tree opened after it in a narrow panel',
  {
    onlyOn: ['desktop', 'web'],
    reason: 'Only Desktop and Web have the Changes view of the working tree; the terminal UI and an ACP editor have no view of git changes.',
    git: {},
    workspace: { 'README.md': '# Demo\nOld intro line.\n' },
  },
  async ({ product, model, workspace }) => {
    await workspace.write('README.md', '# Demo\nNew intro line.\n');
    await workspace.git(['commit', '-q', '-a', '-m', 'Refresh the intro', '-m', REASONS]);
    model.script(say('Ready.'));
    await product.send('Are you ready?');
    await product.waitIdle();

    await product.expectCommitButtonsBesideTree('Refresh the intro');
    await product.expectGitChanges({ 'README.md': { status: 'modified', added: ['New intro line.'], removed: ['Old intro line.'] } });
    await workspace.expectFile('README.md', '# Demo\nNew intro line.\n');
  },
);
