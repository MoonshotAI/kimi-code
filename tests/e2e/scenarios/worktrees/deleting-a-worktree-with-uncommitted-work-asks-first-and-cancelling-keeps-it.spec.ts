import { say, write } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const NOTES = 'Work that has not been committed.\n';
const SOURCE = '# Source checkout\n';
const FIRST_PROMPT = 'Start a conversation in the source checkout.';
const WORKTREE_PROMPT = 'Write notes.md in the new worktree.';

scenario(
  'asks before deleting a worktree with uncommitted work, keeps it on cancellation, and retains both conversations after deletion',
  {
    onlyOn: ['tui', 'desktop', 'web'],
    reason: 'ACP has no request that creates or deletes a worktree.',
    git: {},
    workspace: { 'README.md': SOURCE },
    config: { extra: { permission: { ask: [{ pattern: 'Write' }] } } },
  },
  async ({ product, model, workspace }) => {
    model.script(say('The source conversation is ready.'), write({ path: 'notes.md', content: NOTES }), say('Saved the uncommitted notes.'), say('The source conversation continues.'));

    await product.send(FIRST_PROMPT);
    await product.waitIdle();
    await product.expectReply('The source conversation is ready.');
    await product.newWorktreeSession();
    await product.send(WORKTREE_PROMPT);
    await product.approve();
    await product.waitIdle();
    await product.expectTool({ name: 'Write', target: 'notes.md', status: 'done' });
    await product.expectReply('Saved the uncommitted notes.');
    expect(model.requests('main')[2]?.texts('tool').join('\n'), '模型收到 worktree 中 notes.md 的写入结果').toContain(`Wrote ${NOTES.length} bytes to notes.md`);
    const checkouts = await workspace.worktrees();
    expect(checkouts, '前提：只创建了一个新的 worktree').toHaveLength(1);
    const checkout = checkouts[0]!;
    expect(await checkout.read('notes.md'), '前提：未提交的笔记已写进新 worktree').toBe(NOTES);

    await product.openSession(FIRST_PROMPT);
    await product.deleteWorktree('keep', 1);
    expect((await workspace.worktrees()).map((entry) => entry.path), '取消删除后原来的 worktree 路径仍在').toEqual([checkout.path]);
    expect(await checkout.read('notes.md'), '取消删除后未提交的笔记原样保留').toBe(NOTES);
    await product.deleteWorktree('delete', 1);
    expect(await workspace.worktrees(), '确认删除后 worktree 从列表中移除').toHaveLength(0);
    await expect(checkout.read('.'), '确认删除后 worktree 目录确实不存在').rejects.toThrow(/ENOENT/);
    await product.expectSessions([FIRST_PROMPT, WORKTREE_PROMPT]);

    await product.send('Continue the source conversation after deleting the worktree.');
    await product.waitIdle();
    await product.expectReply('The source conversation continues.');
    const continued = model.requests('main')[3];
    expect(continued?.texts('user'), '删除 worktree 后主会话保留自己的用户消息').toContain(FIRST_PROMPT);
    expect(continued?.texts('assistant'), '删除 worktree 后主会话保留自己的回复').toContain('The source conversation is ready.');
    expect(continued?.texts('user').some((text) => text.includes(WORKTREE_PROMPT)), '主会话不混入已删除 worktree 会话的消息').toBe(false);
    await workspace.expectFile('README.md', SOURCE);
    await workspace.expectMissing('notes.md');
  },
);
