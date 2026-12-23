import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const READ = 'cat notes.txt';
const WRITE = 'cp notes.txt copied.txt';
const QUESTION = 'What do the notes say?';

scenario(
  'runs a ! command in the workspace without starting a turn, sends the command and its output to the model with the next message, and keeps them after a restart',
  {
    onlyOn: ['tui'],
    reason: 'Only the terminal UI has a ! shell mode in its input box; Desktop runs commands in its terminal panel, and ACP and the web UI have no way to run a user command into the conversation.',
    workspace: { 'notes.txt': 'written in the workspace\n' },
  },
  async ({ product, model, workspace }) => {
    model.script(say('Hello there.'), say('They say they were written in the workspace.'), say('You copied the notes to copied.txt.'));
    await product.send('Hello.');
    await product.waitIdle();
    await product.expectReply('Hello there.');

    await product.runShell(READ);
    await product.expectShellOutput(READ, 'written in the workspace');
    await product.runShell(WRITE);
    await workspace.expectFile('copied.txt', 'written in the workspace\n');
    expect(model.requests('main'), '运行两条 ! 命令不会开启新的模型请求').toHaveLength(1);

    await product.send(QUESTION);
    await product.waitIdle();
    await product.expectReply('They say they were written in the workspace.');
    const sent = model.requests('main')[1]?.userTextsSinceReply.join('\n') ?? '';
    const order = [READ, 'written in the workspace', WRITE, QUESTION].map((text) => sent.indexOf(text));
    expect(order.every((at) => at >= 0) || sent, '命令、输出和问题都随下一条消息交给模型').toBe(true);
    expect(order, '模型依次收到读命令、输出、复制命令和问题').toEqual(order.toSorted((a, b) => a - b));

    await product.restart();
    await product.expectShellOutput(READ, 'written in the workspace');
    await product.expectReply('They say they were written in the workspace.');
    await product.send('What did I copy?');
    await product.waitIdle();
    await product.expectReply('You copied the notes to copied.txt.');
    const requests = model.requests('main');
    expect(requests, '! 命令与重启不额外触发模型请求').toHaveLength(3);
    expect(requests[2]?.texts('user').join('\n'), '重启后复制命令仍保留在发给模型的历史中').toContain(WRITE);
  },
);
