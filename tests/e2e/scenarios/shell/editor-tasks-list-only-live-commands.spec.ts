import { bash, held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'lists live commands in the editor and drops each completed task without contacting the model for /tasks',
  { onlyOn: ['acp'], reason: 'ACP returns a textual task list directly to the editor.' },
  async ({ product, model, workspace }) => {
    const build = 'Build the maps';
    const check = 'Check the maps';
    model.script(
      bash({ command: 'while [ ! -f build.go ]; do sleep 0.1; done; echo built > build.txt', description: build, run_in_background: true }),
      bash({ command: 'while [ ! -f check.go ]; do sleep 0.1; done; echo checked > check.txt', description: check, run_in_background: true }),
      say('Both jobs started.'),
      held('checked', say('Checks finished.')),
      held('built', say('Build finished.')),
    );
    await product.send('Run the build and checks.');
    await product.approve();
    await product.approve();
    await product.waitIdle();
    await product.expectReply('Both jobs started.');
    await product.waitForUsageUpdates(1);
    const task = (request: number, description: string) => {
      const result = model.requests('main')[request]?.texts('tool').at(-1) ?? '';
      const id = /^task_id: (\S+)$/m.exec(result)?.[1];
      if (!id) throw new Error(`No task ID in the launch receipt for ${description}.`);
      expect(result.split('\n'), '任务号来自对应命令的启动回执').toContain(`description: ${description}`);
      return { id, description };
    };
    const building = task(1, build);
    const checking = task(2, check);
    expect(building.id, '两条命令不会复用同一任务编号').not.toBe(checking.id);
    await product.listEditorTasks([building, checking]);
    expect(model.requests('main'), '查询两个任务只使用编辑器命令').toHaveLength(3);

    await workspace.write('check.go', '');
    const checked = await model.hold('checked').reached();
    model.hold('checked').release();
    await product.waitForUsageUpdates(2);
    await product.expectTranscript('Checks finished.');
    expect(checked.userTextsSinceReply.join('\n'), '先完成的通知属于检查任务').toContain(`task:${checking.id}:completed`);
    await product.listEditorTasks([building]);
    await workspace.expectFile('check.txt', 'checked\n');
    await workspace.expectMissing('build.txt');

    await workspace.write('build.go', '');
    const built = await model.hold('built').reached();
    model.hold('built').release();
    await product.waitForUsageUpdates(3);
    await product.expectTranscript('Build finished.');
    expect(built.userTextsSinceReply.join('\n'), '后完成的通知属于构建任务').toContain(`task:${building.id}:completed`);
    await product.listEditorTasks([]);
    await workspace.expectFile('build.txt', 'built\n');
    expect(model.requests('main'), '三次查询均未占用模型请求，两个完成通知各一次').toHaveLength(5);
  },
);
