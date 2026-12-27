import { bash, held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'stops just one of two background commands and reports the other command’s failure separately',
  { except: { acp: 'An editor cannot stop one background command over ACP.' } },
  async ({ product, model, workspace }) => {
    const watcher = 'Watch the queue';
    const build = 'Compile the project';
    const stopped = 'The watcher has stopped.';
    const failed = 'The compiler reported a failure.';
    const gate = 'while [ ! -f finish.go ]; do sleep 0.1; done';
    model.script(
      bash({ command: `${gate}; echo unexpected > watcher.txt`, description: watcher, run_in_background: true }),
      bash({ command: `${gate}; printf 'build-%s\\n' broken | tee -a build.txt; exit 7`, description: build, run_in_background: true }),
      say('Both jobs are running.'),
      held('watcher stopped', say(stopped)),
      held('build failed', say(failed)),
      say('Neither job is running.'),
    );

    await product.send('Start the watcher and the build in the background.');
    await product.approve();
    await product.approve();
    await product.waitIdle();
    await product.expectReply('Both jobs are running.');
    await product.expectTask({ description: watcher, status: 'running' });
    await product.expectTask({ description: build, status: 'running' });

    await product.stopTask(watcher);
    const killed = await model.hold('watcher stopped').reached();
    model.hold('watcher stopped').release();
    await product.waitIdle();
    await product.expectReply(stopped);
    await product.expectTask({ description: watcher, status: 'stopped' });
    await product.expectTask({ description: build, status: 'running' });
    expect(killed.userTextsSinceReply.join('\n'), '停止通知属于用户选中的任务').toContain(`${watcher} was stopped`);

    await workspace.write('finish.go', '');
    const error = await model.hold('build failed').reached();
    model.hold('build failed').release();
    await product.waitIdle();
    await product.expectReply(failed);
    await product.expectTask({ description: build, status: 'failed', output: 'build-broken' });
    await product.expectTask({ description: watcher, status: 'stopped' });
    expect(error.userTextsSinceReply.join('\n'), '另一任务的失败通知带有正确的任务名').toContain(`${build} failed`);
    await workspace.expectMissing('watcher.txt');
    await workspace.expectFile('build.txt', 'build-broken\n');

    await product.send('Which jobs are still running?');
    await product.waitIdle();
    await product.expectReply('Neither job is running.');
    const requests = model.requests('main');
    expect(requests, '两个任务各汇报一次，追问时不再触发通知回合').toHaveLength(6);
    const history = requests[5]!.texts('user').join('\n');
    expect(history.match(/type="task\.(?:killed|failed)"/g), '停止和失败事件各出现一次，顺序正确').toEqual(['type="task.killed"', 'type="task.failed"']);
  },
);
