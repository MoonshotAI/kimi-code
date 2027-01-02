import { bash, held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'moves a running command to the background, lets the turn go on, and reports back when the command finishes',
  { except: { acp: 'An editor cannot move a running command to the background over ACP.' } },
  async ({ product, model, workspace }) => {
    const command = "printf 'rea%s\\n' dy; while [ ! -f gate.txt ]; do sleep 0.1; done; printf 'don%s\\n' e";
    const description = 'Run the slow build';
    model.script(bash({ command, description }), say('The build runs in the background.'), held('notified', say('The build finished.')), say('The build is done.'));

    await product.send('Run the slow build.');
    await product.approve();
    await product.expectTool({ name: 'Bash', target: command, status: 'running', output: 'ready' });
    await product.background();
    await product.waitIdle();
    await product.expectReply('The build runs in the background.');
    await product.expectTool({ name: 'Bash', target: command, status: 'done' });
    await product.expectTask({ description, status: 'running' });

    await workspace.write('gate.txt', '');
    await model.hold('notified').reached();
    model.hold('notified').release();
    await product.waitIdle();
    await product.expectReply('The build finished.');
    await product.expectTask({ description, status: 'done', output: 'done' });

    const requests = model.requests('main');
    expect(requests, '命令转后台及完成汇报各请求模型一次').toHaveLength(3);
    expect(requests[1]?.texts('tool').join('\n'), '模型获知命令是用户主动转到后台的').toContain('detached_by_user: true');
    expect(requests[2]?.userTextsSinceReply.join('\n'), '后台命令完成时模型收到完成通知').toContain(`${description} completed.`);

    await product.restart();
    await product.expectReply('The build finished.');
    expect(model.requests('main'), '重启后不重复发送后台命令完成通知').toHaveLength(3);

    await product.send('Is the build done?');
    await product.waitIdle();
    await product.expectReply('The build is done.');
    expect(model.requests('main'), '重启后追问只增加一次模型请求').toHaveLength(4);
  },
);
