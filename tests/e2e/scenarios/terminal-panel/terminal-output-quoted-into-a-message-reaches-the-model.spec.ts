import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const QUOTED = 'quote-me-from-the-terminal';
const PROMPT = 'What does this terminal line mean?';

scenario(
  'sends a terminal line the user adds to the chat to the model ahead of the typed text, and keeps the quote in the history after a restart',
  {
    onlyOn: ['desktop'],
    reason: 'Only Desktop has a terminal panel; the terminal UI runs inside a terminal, an ACP editor brings its own, and the web UI cannot start a shell.',
  },
  async ({ product, model }) => {
    model.script(say('It is a line your shell printed.'), say('It came from the echo command.'));

    await product.runInTerminal(`echo ${QUOTED}`);
    await product.expectTerminal(QUOTED);
    await product.quoteTerminalOutput(QUOTED, PROMPT);
    await product.waitIdle();
    await product.expectReply('It is a line your shell printed.');
    const sent = model.requests('main')[0]?.userTextsSinceReply.join('\n') ?? '';
    expect(sent, '终端里选中引用的输出交给了模型').toContain(QUOTED);
    expect(sent.indexOf(QUOTED), '终端引用排在用户输入的问题之前').toBeLessThan(sent.indexOf(PROMPT));

    await product.restart();
    await product.expectReply('It is a line your shell printed.');
    await product.send('Where did it come from?');
    await product.waitIdle();
    await product.expectReply('It came from the echo command.');
    const requests = model.requests('main');
    expect(requests, '引用与重启后追问各请求模型一次').toHaveLength(2);
    expect(requests[1]?.texts('user').join('\n'), '重启后发给模型的历史仍保留终端引用').toContain(QUOTED);
  },
);
