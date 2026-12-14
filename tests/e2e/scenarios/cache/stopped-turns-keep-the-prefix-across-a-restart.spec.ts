import { bash, edit, held, remindersIn, say, unitsOf } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const INTERRUPTED = 'The previous turn was interrupted by the user before completion';

scenario(
  'keeps the prompt cache prefix across a restart after the user stopped one turn while the model wrote and another while a command ran',
  { workspace: { 'b.txt': 'old\n' } },
  async ({ product, model, workspace }) => {
    const command = "printf 'rea%s\\n' dy; sleep 30";
    const pending = edit({ path: 'b.txt', old_string: 'old', new_string: 'new' }, { text: 'Let me update b.txt.' });
    model.script(
      held('writing', pending, unitsOf(pending)),
      bash(command),
      say('The edit never ran, and the command printed ready before you stopped it.'),
      say('Nothing is running any more.'),
    );

    await product.send('Update b.txt.');
    await model.hold('writing').reached();
    await product.expectReply('Let me update b.txt.');
    await product.stop();
    await product.waitIdle();
    model.hold('writing').release();

    await product.send('Run the slow command instead.');
    await product.approve();
    await product.expectTool({ name: 'Bash', target: command, status: 'running', output: 'ready' });
    await product.stop();
    await product.waitIdle();
    await product.expectTool({ name: 'Bash', target: command, status: 'failed', output: 'ready' });

    await product.send('What happened?');
    await product.waitIdle();
    await product.expectReply('The edit never ran, and the command printed ready before you stopped it.');

    await product.restart();
    await product.send('Is anything still running?');
    await product.waitIdle();
    await product.expectReply('Nothing is running any more.');

    const requests = model.requests('main');
    expect(requests.map((request) => request.state), '写到一半的请求被产品取消，其余模型请求正常结束').toEqual(['aborted', 'finished', 'finished', 'finished']);
    const interruptions = (index: number) => requests[index]?.texts('user').flatMap(remindersIn).filter((reminder) => reminder.startsWith(INTERRUPTED));
    expect(interruptions(1), '停掉模型输出后，下一轮收到一次回合中断提醒').toHaveLength(1);
    expect(interruptions(2), '再停掉命令后，历史里保留两次回合中断提醒').toHaveLength(2);
    expect(requests[2]?.texts('tool').join('\n'), '停掉命令后，模型仍收到命令已打印的 ready').toMatch(/(^|\n)ready(\n|$)/);
    const main = model.promptCache().filter((entry) => entry.role === 'main');
    expect(main.map((entry) => entry.baseline), '两次停止及重启后，主通道逐次接续缓存前缀').toEqual([undefined, ...main.slice(0, -1).map((entry) => entry.request)]);
    expect(main.every((entry) => entry.break === undefined), '停止模型、停止命令及重启都没有打断提示词缓存').toBe(true);
    await workspace.expectFile('b.txt', 'old\n');
  },
);
