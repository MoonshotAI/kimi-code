import { bash, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const FIRST = 'Count the lines of notes.txt.';

scenario(
  'a session started with kimi -p goes on in the terminal UI and then with kimi -c -p',
  { onlyOn: ['print'], reason: 'The session starts with kimi -p; the terminal UI joins as a second terminal.', workspace: { 'notes.txt': 'one\ntwo\n' } },
  async ({ product, model, secondTerminal }) => {
    model.script(bash('grep -c "" notes.txt'), say('It has 2 lines.'), say('The longest one is three letters.'), say('One line starts with t.'));

    await product.typeCommand(`kimi -p '${FIRST}'`);
    await product.expectExitCode(0);
    await product.expectOnTerminal('• It has 2 lines.');

    const terminal = await secondTerminal();
    await terminal.openSession(FIRST);
    await terminal.expectTranscript('It has 2 lines.');
    await terminal.send('How long is the longest line?');
    await terminal.waitIdle();
    await terminal.expectReply('The longest one is three letters.');
    await terminal.exit();

    await product.typeCommand("kimi -c -p 'How many start with t?'", { continues: true });
    await product.expectExitCode(0);
    await product.expectOnTerminal('• One line starts with t.');
    expect(model.requests('main').at(-1)!.texts('assistant'), '最后一次提问带着命令行和终端界面里的两条回复').toEqual(expect.arrayContaining(['It has 2 lines.', 'The longest one is three letters.']));
  },
);
