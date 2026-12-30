import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const LINES = Array.from({ length: 40 }, (_, index) => `note ${index + 1}`);
const EDITED = LINES.with(19, 'note twenty').with(20, 'note twenty-one');
const text = (lines: readonly string[]): string => `${lines.join('\n')}\n`;

scenario(
  'sends a comment dragged over several changed lines to the model with every line, after the panel showed another tab',
  {
    onlyOn: ['desktop', 'web'],
    reason: 'Only Desktop and Web have the Changes view of the working tree; the terminal UI and an ACP editor have no view of git changes.',
    git: {},
    workspace: { 'guide.md': text(LINES) },
  },
  async ({ product, model, workspace }) => {
    model.script(say('Ready.'), say('Both lines are spelled out now.'));
    await product.send('Are you ready?');
    await product.waitIdle();
    await workspace.write('guide.md', text(EDITED));
    await workspace.write('other.md', 'other\n');
    const changes = {
      'guide.md': { status: 'modified', added: ['note twenty', 'note twenty-one'], removed: ['note 20', 'note 21'] },
      'other.md': { status: 'added', added: ['other'] },
    } as const;
    await product.expectGitChanges(changes);

    await product.startChangesComment('guide.md', { from: 'note twenty-one', to: 'note twenty' }, 'Use digits here');
    await product.expectChangesComment('Use digits here', { path: 'guide.md', line: 'note twenty-one' });
    await product.expectChangesKeptAcrossTabs('other.md');
    await product.expectChangesComment('Use digits here', { path: 'guide.md', line: 'note twenty-one' });

    await product.sendChangesComment('Please change both.', 'click the comment');
    await product.waitIdle();
    await product.expectReply('Both lines are spelled out now.');
    const sent = model.requests('main')[1]?.userTextsSinceReply.join('\n') ?? '';
    expect(sent, '评论的来源写着完整的行号范围').toContain('guide.md:L20-L21');
    expect(sent, '范围里的每一行代码都交给了模型').toContain('> note twenty\n> note twenty-one');
    expect(sent, '评论的文字在前，随后写的消息在后，都交给了模型').toMatch(/Use digits here[\s\S]*Please change both\./);
    await workspace.expectFile('guide.md', text(EDITED));
    await workspace.expectFile('other.md', 'other\n');
  },
);
