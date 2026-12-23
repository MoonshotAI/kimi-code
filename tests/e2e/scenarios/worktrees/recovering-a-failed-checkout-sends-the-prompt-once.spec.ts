import { say, write } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const question = 'Write the trail report.';
const source = 'Keep the original route.\n';
const result = 'Checked the hill trail.\n';

for (const choice of ['retry', 'local'] as const) {
  scenario(
    choice === 'retry'
      ? 'retries a failed checkout and runs the original message exactly once in the new worktree'
      : 'switches to local mode after a checkout failure and runs the pending message only in the source',
    {
      onlyOn: ['desktop', 'web'],
      reason: 'The window clients hold the first prompt while the checkout is created and offer recovery actions.',
      workspace: { 'trail.txt': source, '.gitattributes': 'trail.txt filter=trail\n' },
      git: {},
      config: { extra: { permission: { ask: [{ pattern: 'Write' }] } } },
    },
    async ({ product, model, workspace }) => {
      model.script(say('Ready at the original checkout.'), write({ path: 'report.txt', content: result }), say('Report saved.'));
      await product.send('Start the survey.');
      await product.waitIdle();
      await product.expectReply('Ready at the original checkout.');
      await product.newWorktreeSession();
      const branches = () => workspace.git(['branch', '--format=%(refname:short)']);
      const original = await branches();
      await workspace.git(['config', 'filter.trail.smudge', 'false']);
      await workspace.git(['config', 'filter.trail.required', 'true']);
      await product.sendToBlockedWorktree(question);
      expect(await workspace.worktrees(), '失败后没有遗留工作树').toHaveLength(0);
      expect(await branches(), '失败后没有遗留分支').toBe(original);
      expect(model.requests('main'), '创建失败的消息还未交给模型').toHaveLength(1);
      await workspace.expectMissing('report.txt');
      await workspace.git(['config', '--unset', 'filter.trail.required']);
      await product.resolveWorktreeFailure(choice);
      const pending = await workspace.worktrees();
      expect(pending, '批准前的检出数与恢复选择一致').toHaveLength(choice === 'retry' ? 1 : 0);
      if (choice === 'retry') {
        await product.expectWorktreeWrite(pending[0]!.path, 'report.txt');
        await pending[0]!.expectMissing('report.txt');
      } else {
        await product.expectApproval({ name: 'Write', target: 'report.txt' });
      }
      await workspace.expectMissing('report.txt');
      await product.approve();
      await product.waitIdle();
      await product.expectReply('Report saved.');
      await product.expectTool({ name: 'Write', target: 'report.txt', status: 'done' });
      const requests = model.requests('main');
      expect(requests, '恢复后原问题和工具回执各发一次').toHaveLength(3);
      expect(requests[1]?.texts('user').filter((text) => text === question), '模型收到唯一的待处理原文').toEqual([question]);
      expect(requests[1]?.texts('assistant'), '新会话不混入主目录原会话的回复').toEqual([]);
      expect(requests[2]?.texts('tool').at(-1), '模型收到同一文件的写入回执').toContain(`Wrote ${result.length} bytes to report.txt`);
      const linked = await workspace.worktrees();
      if (choice === 'retry') {
        expect(linked, '重试后只创建一个检出目录').toHaveLength(1);
        expect(linked[0]!.path, '批准前后的工作树一致').toBe(pending[0]!.path);
        expect(await linked[0]!.read('report.txt'), '原问题在重试成功的工作树执行').toBe(result);
        await workspace.expectMissing('report.txt');
      } else {
        expect(linked, '改用本地后没有创建工作树').toHaveLength(0);
        expect(await branches(), '改用本地后仍只有原分支').toBe(original);
        await workspace.expectFile('report.txt', result);
      }
      await workspace.expectFile('trail.txt', source);
    },
  );
}
