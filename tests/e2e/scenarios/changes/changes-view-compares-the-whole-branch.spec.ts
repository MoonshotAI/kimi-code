import { say } from '@moonshot-ai/testkit/model';

import { scenario } from '../../support/scenario';

scenario(
  'compares a whole branch with its base in the Changes view, counting committed edits and untracked files alike',
  {
    onlyOn: ['desktop', 'web'],
    reason: 'Only Desktop and Web have the Changes view of the working tree; the terminal UI and an ACP editor have no view of git changes.',
    git: {},
    workspace: { 'README.md': '# Demo\nOld intro line.\n' },
  },
  async ({ product, model, workspace }) => {
    await workspace.git(['branch', '-M', 'main']);
    await workspace.git(['checkout', '-q', '-b', 'feature']);
    await workspace.write('README.md', '# Demo\nNew intro line.\n');
    await workspace.git(['commit', '-q', '-a', '-m', 'Refresh the intro']);
    await workspace.write('notes.txt', 'first note\nsecond note\n');
    const notes = { 'notes.txt': { status: 'added', added: ['first note', 'second note'] } } as const;

    model.script(say('Ready.'));
    await product.send('Are you ready?');
    await product.waitIdle();
    await product.expectGitChanges(notes);

    await product.selectChangesScope('branch');
    await product.expectGitChanges({
      'README.md': { status: 'modified', added: ['New intro line.'], removed: ['Old intro line.'] },
      ...notes,
    });

    await product.selectChangesScope('uncommitted');
    await product.expectGitChanges(notes);
    await workspace.expectFile('README.md', '# Demo\nNew intro line.\n');
    await workspace.expectFile('notes.txt', 'first note\nsecond note\n');
  },
);
