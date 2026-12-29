import { say } from '@moonshot-ai/testkit/model';

import { scenario } from '../../support/scenario';

const LINES = ['first note', 'second note'];
const text = (lines: readonly string[]): string => `${lines.join('\n')}\n`;

scenario(
  'turns down a base that does not exist and keeps comparing with the current one, then switches to a base that does',
  {
    onlyOn: ['desktop', 'web'],
    reason: 'Only Desktop and Web have the Changes view of the working tree; the terminal UI and an ACP editor have no view of git changes.',
    git: {},
    workspace: { 'guide.md': text(LINES) },
  },
  async ({ product, model, workspace }) => {
    await workspace.git(['branch', '-M', 'main']);
    await workspace.git(['checkout', '-q', '-b', 'feature']);
    await workspace.write('guide.md', text(['first note', 'changed note']));
    await workspace.git(['commit', '-q', '-a', '-m', 'Change a note']);
    await workspace.git(['branch', 'halfway']);
    await workspace.write('extra.md', 'one more\n');
    const extra = { 'extra.md': { status: 'added', added: ['one more'] } } as const;
    const all = { 'guide.md': { status: 'modified', added: ['changed note'], removed: ['second note'] }, ...extra } as const;

    model.script(say('Ready.'));
    await product.send('Are you ready?');
    await product.waitIdle();
    await product.selectChangesScope('branch');
    await product.expectGitChanges(all);

    await product.compareChangesWith('test', 'not found');
    await product.expectGitChanges(all);
    await product.compareChangesWith('halfway', 'found');
    await product.expectGitChanges(extra);
    await workspace.expectFile('guide.md', text(['first note', 'changed note']));
    await workspace.expectFile('extra.md', 'one more\n');
  },
);
