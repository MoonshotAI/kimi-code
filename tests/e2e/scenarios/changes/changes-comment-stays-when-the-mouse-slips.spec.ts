import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'keeps a comment in the message input when the mouse slips while the user clicks it, or when the user clicks it three times',
  {
    onlyOn: ['desktop', 'web'],
    reason: 'Only Desktop and Web have the Changes view of the working tree; the terminal UI and an ACP editor have no view of git changes.',
    git: {},
    workspace: { 'README.md': '# Demo\nOld intro line.\n' },
  },
  async ({ product, model, workspace }) => {
    model.script(say('Ready.'), say('The intro is longer now.'), say('The second line is gone.'));
    await product.send('Are you ready?');
    await product.waitIdle();
    await workspace.write('README.md', '# Demo\nNew intro line.\nSecond line.\n');
    await product.expectGitChanges({ 'README.md': { status: 'modified', added: ['New intro line.', 'Second line.'], removed: ['Old intro line.'] } });

    await product.startChangesComment('README.md', { from: 'New intro line.', to: 'Second line.' }, 'Too short');
    await product.sendChangesComment('Please write more.', 'nudge the comment');
    await product.waitIdle();
    await product.expectReply('The intro is longer now.');
    await product.startChangesComment('README.md', { from: 'New intro line.', to: 'Second line.' }, 'Not needed');
    await product.sendChangesComment('Please drop it.', 'click the comment three times');
    await product.waitIdle();
    await product.expectReply('The second line is gone.');

    const [, first, second] = model.requests('main').map((request) => request.userTextsSinceReply.join('\n'));
    expect(first, '按住评论时鼠标动了一下，评论和随后写的消息都交给了模型').toMatch(/Too short[\s\S]*Please write more\./);
    expect(second, '连点评论三次，评论和随后写的消息都交给了模型').toMatch(/Not needed[\s\S]*Please drop it\./);
    await workspace.expectFile('README.md', '# Demo\nNew intro line.\nSecond line.\n');
  },
);
