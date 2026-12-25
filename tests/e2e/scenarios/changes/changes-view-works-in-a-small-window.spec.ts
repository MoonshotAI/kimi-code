import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'keeps the Changes view usable in a small window: the file tree opens from the menu, both sides fit without the sidebar, and a comment reaches the model',
  {
    onlyOn: ['web'],
    reason: 'Only a page has a window a scenario can resize; Desktop meets a small screen on the Windows runners.',
    git: {},
    workspace: { 'README.md': '# Demo\nOld intro line.\n' },
  },
  async ({ product, model, workspace }) => {
    model.script(say('Ready.'), say('Both lines are longer now.'));
    await product.send('Are you ready?');
    await product.waitIdle();
    await product.resize('small');
    await workspace.write('README.md', '# Demo\nNew intro line.\nSecond line.\n');
    await product.expectGitChanges({ 'README.md': { status: 'modified', added: ['New intro line.', 'Second line.'], removed: ['Old intro line.'] } });

    await product.expectChangesLayout('wide');
    await product.expectChangesKeptAcrossTabs('README.md');
    await product.startChangesComment('README.md', { from: 'New intro line.', to: 'Second line.' }, 'Too short for the introduction of this demo project');
    await product.sendChangesComment('Please fix both.', 'click the input');
    await product.waitIdle();
    await product.expectReply('Both lines are longer now.');
    const sent = model.requests('main')[1]?.userTextsSinceReply.join('\n') ?? '';
    expect(sent, '评论的两行代码交给了模型').toContain('> New intro line.\n> Second line.');
    expect(sent, '评论的文字和随后写的消息都交给了模型').toMatch(/Too short for the introduction of this demo project[\s\S]*Please fix both\./);
    await workspace.expectFile('README.md', '# Demo\nNew intro line.\nSecond line.\n');
  },
);
