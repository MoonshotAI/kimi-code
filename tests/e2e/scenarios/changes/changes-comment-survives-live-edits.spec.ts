import { say } from '@moonshot-ai/testkit/model';

import { scenario } from '../../support/scenario';

const LINES = Array.from({ length: 40 }, (_, index) => `note ${index + 1}`);
const EDITED = LINES.with(19, 'note twenty');
const text = (lines: readonly string[]): string => `${lines.join('\n')}\n`;

scenario(
  'keeps a half-written comment with its line while the file changes on disk, and keeps its text when the line is gone',
  {
    onlyOn: ['desktop', 'web'],
    reason: 'Only Desktop and Web have the Changes view of the working tree; the terminal UI and an ACP editor have no view of git changes.',
    git: {},
    workspace: { 'guide.md': text(LINES) },
  },
  async ({ product, model, workspace }) => {
    model.script(say('Ready.'));
    await product.send('Are you ready?');
    await product.waitIdle();
    await workspace.write('guide.md', text(EDITED));
    await product.expectGitChanges({ 'guide.md': { status: 'modified', added: ['note twenty'], removed: ['note 20'] } });
    await product.startChangesComment('guide.md', 'note twenty', 'Spell out the');

    await workspace.write('guide.md', text(['A new first line', ...EDITED]));
    await product.expectGitChanges({ 'guide.md': { status: 'modified', added: ['A new first line', 'note twenty'], removed: ['note 20'] } });
    await product.expectChangesComment('Spell out the', { path: 'guide.md', line: 'note twenty' });

    const rewritten = text(['A new first line', ...LINES.with(19, 'note 20, rewritten')]);
    await workspace.write('guide.md', rewritten);
    await product.expectGitChanges({ 'guide.md': { status: 'modified', added: ['A new first line', 'note 20, rewritten'], removed: ['note 20'] } });
    await product.expectChangesComment('Spell out the', 'line gone');
    await workspace.expectFile('guide.md', rewritten);
  },
);
