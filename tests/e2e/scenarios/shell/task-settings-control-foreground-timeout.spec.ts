import { bash, call, held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const command = 'while [ ! -f publish.go ]; do sleep 0.1; done; echo published > result.txt';
const description = 'Publish the report';

for (const override of [false, true]) {
  scenario(
    override
      ? 'moves a timed-out command to the background when task overrides the older background setting'
      : 'ends a timed-out command when task leaves the older background setting in force',
    {
      config: {
        extra: {
          background: { bash_auto_background_on_timeout: false },
          task: { bash_task_timeout_s: 0, ...(override ? { bash_auto_background_on_timeout: true } : {}) },
        },
      },
    },
    async ({ product, model, workspace }) => {
      const report = override ? 'The report is still running.' : 'The report stopped.';
      model.script(
        bash({ command, description, timeout: 1 }),
        call('TaskList', {}),
        say(report),
        ...(override ? [held('published', say('The report is available.'))] : []),
      );
      await product.send('Publish the report and list the active jobs.');
      await product.approve();
      await product.waitIdle();
      await product.expectReply(report);
      await workspace.expectMissing('result.txt');
      const requests = model.requests('main');
      expect(requests, '前台等待结束后已收到命令结果和活动任务清单').toHaveLength(3);
      const receipt = requests[1]!.texts('tool').at(-1) ?? '';
      const tasks = requests[2]!.texts('tool').at(-1) ?? '';
      if (!override) {
        await product.expectTool({ name: 'Bash', target: command, status: 'failed' });
        expect(receipt, '新配置未指定同名字段时沿用旧配置，超时终止').toContain('Command killed by timeout (1s)');
        expect(tasks.split('\n'), '被终止的命令不在活动列表中').toContain('active_background_tasks: 0');
        return;
      }
      const id = /^task_id: (\S+)$/m.exec(receipt)?.[1];
      expect(id, '新配置允许自动转后台，命令回执包含任务编号').toBeTruthy();
      expect(receipt, '命令在后台继续运行').toContain('status: running');
      expect(receipt, '超时转后台不是用户手动操作').not.toContain('detached_by_user: true');
      expect(tasks.split('\n'), '活动清单中只保留这一项').toContain('active_background_tasks: 1');
      expect(tasks.split('\n'), '活动任务编号与超时回执相符').toContain(`task_id: ${id}`);
      expect(tasks.split('\n'), '自动转后台的命令由当前会话持有且仍在运行').toContain('status: running');
      await workspace.write('publish.go', '');
      const completed = await model.hold('published').reached();
      model.hold('published').release();
      await expect.poll(() => completed.state, { message: '模型已完成对后台任务通知的回复', timeout: 30_000 }).toBe('finished');
      await product.waitIdle();
      await product.expectReply('The report is available.');
      expect(completed.userTextsSinceReply.join('\n'), '完成通知指向同一条自动转后台的命令').toContain(`task:${id}:completed`);
      expect(model.requests('main'), '后台命令仅完成一次').toHaveLength(4);
      await workspace.expectFile('result.txt', 'published\n');
    },
  );
}
