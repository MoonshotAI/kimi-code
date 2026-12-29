import { say } from '@moonshot-ai/testkit/model';

import { scenario } from '../../support/scenario';

scenario(
  'keeps an open Changes view in step with files the user edits, creates and deletes outside the product and with a commit, without reopening it',
  {
    onlyOn: ['desktop', 'web'],
    reason: 'Only Desktop and Web have the Changes view of the working tree; the terminal UI and an ACP editor have no view of git changes.',
    git: {},
    workspace: { 'README.md': '# Demo\nOld intro line.\n', 'legacy.txt': 'one\ntwo\n' },
  },
  async ({ product, model, workspace }) => {
    model.script(say('Ready.'));
    await product.send('Are you ready?');
    await product.waitIdle();
    await product.expectGitChanges({});

    await workspace.write('README.md', '# Demo\nNew intro line.\n');
    const edited = { 'README.md': { status: 'modified', added: ['New intro line.'], removed: ['Old intro line.'] } } as const;
    await product.expectGitChanges(edited);

    await workspace.write('notes.txt', 'external note\n');
    await product.expectGitChanges({ ...edited, 'notes.txt': { status: 'added', added: ['external note'] } });

    await workspace.git(['rm', '-q', 'legacy.txt']);
    await product.expectGitChanges({
      ...edited,
      'notes.txt': { status: 'added', added: ['external note'] },
      'legacy.txt': { status: 'deleted', removed: ['one', 'two'] },
    });

    await workspace.write('README.md', '# Demo\nNewer intro line.\n');
    await product.expectGitChanges({
      'README.md': { status: 'modified', added: ['Newer intro line.'], removed: ['Old intro line.'] },
      'notes.txt': { status: 'added', added: ['external note'] },
      'legacy.txt': { status: 'deleted', removed: ['one', 'two'] },
    });

    await workspace.git(['add', '-A']);
    await workspace.git(['commit', '-q', '-m', 'Ship the notes']);
    await product.expectGitChanges({});
    await workspace.expectFile('README.md', '# Demo\nNewer intro line.\n');
    await workspace.expectFile('notes.txt', 'external note\n');
    await workspace.expectMissing('legacy.txt');
  },
);
