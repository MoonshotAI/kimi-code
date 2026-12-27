import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const FROM_THE_COMMAND_LINE = 'Only the terminal UI is started from a command the user types, so only there do -S and the resume command printed at exit reopen a session.';

scenario(
  'reopens an earlier session with the command the terminal UI printed when it quit, then another from the kimi -S picker, each carrying on with only its own history',
  { onlyOn: ['tui'], reason: FROM_THE_COMMAND_LINE },
  async ({ product, model }) => {
    model.script(say('About the parser.'), say('About the lexer.'), say('Parser errors carry their line.'), say('The lexer skips comments.'));

    await product.send('Describe the parser.');
    await product.waitIdle();
    await product.newSession();
    await product.send('Describe the lexer.');
    await product.waitIdle();
    await product.openSession('Describe the parser.');

    await product.relaunch('printed-resume-command');
    await product.send('How are parser errors reported?');
    await product.waitIdle();
    await product.expectReply('Parser errors carry their line.');
    const printed = model.requests('main')[2]?.texts('user') ?? [];
    expect(printed, '照退出时打印的命令重开的是退出前打开的会话').toContain('Describe the parser.');
    expect(printed, '照退出时打印的命令重开后，请求里没有另一个会话的提问').not.toContain('Describe the lexer.');

    await product.relaunch({ pick: 'Describe the lexer.' });
    await product.send('Does the lexer skip comments?');
    await product.waitIdle();
    await product.expectReply('The lexer skips comments.');
    const picked = model.requests('main')[3]?.texts('user') ?? [];
    expect(picked, '在 kimi -S 的选择器里选中的会话接着聊，请求带着它自己的提问').toContain('Describe the lexer.');
    expect(picked, '在选择器里选中的会话接着聊，请求里没有另一个会话的提问').not.toContain('Describe the parser.');
  },
);
