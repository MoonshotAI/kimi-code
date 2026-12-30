import { bash, edit, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'keeps the old mode on Esc and applies the preselected permission shortcut on Enter',
  {
    outsideGit: 'The edit has to ask, to tell the modes apart.',
    onlyOn: ['tui'],
    reason: 'The /yolo and /auto shortcuts open a selection dialog in the terminal UI.',
    workspace: { 'note.txt': 'draft\n', 'keep/one.txt': 'one\n', 'scratch/two.txt': 'two\n' },
  },
  async ({ product, model, workspace }) => {
    const change = edit({ path: 'note.txt', old_string: 'draft', new_string: 'final' });
    const keep = 'rm -rf keep';
    const remove = 'rm -rf scratch';
    model.script(change, say('Edit declined.'), change, bash(keep), say('Kept the first copy.'), bash(remove), say('Removed the second copy.'));

    await product.usePermissionShortcut('yolo', 'cancel');
    await product.send('Finish the note.');
    await product.expectApproval({ name: 'Edit', target: 'note.txt' });
    await product.reject();
    await product.waitIdle();
    await product.expectTool({ name: 'Edit', target: 'note.txt', status: 'rejected' });
    await workspace.expectFile('note.txt', 'draft\n');

    await product.usePermissionShortcut('yolo', 'confirm');
    await product.usePermissionShortcut('auto', 'cancel');
    await product.send('Finish the note and remove the first copy.');
    await product.expectApproval({ name: 'Bash', target: keep });
    await workspace.expectFile('note.txt', 'final\n');
    await product.reject();
    await product.waitIdle();
    await product.expectTool({ name: 'Bash', target: keep, status: 'rejected' });
    await workspace.expectFile('keep/one.txt', 'one\n');

    await product.usePermissionShortcut('auto', 'confirm');
    await product.send('Remove the second copy.');
    await product.waitIdle();
    await product.expectTool({ name: 'Bash', target: remove, status: 'done' });
    await product.expectReply('Removed the second copy.');
    await workspace.expectMissing('scratch/two.txt');
    await workspace.expectFile('keep/one.txt', 'one\n');
    const requests = model.requests('main');
    expect(requests, '三轮对话和四次工具结果恰好发出七次请求，权限命令没有发给模型').toHaveLength(7);
    expect(requests[4]?.texts('tool').at(-1), '取消自动模式后，模型收到拒绝删除的结果').toContain('was not run because the user rejected');
  },
);
