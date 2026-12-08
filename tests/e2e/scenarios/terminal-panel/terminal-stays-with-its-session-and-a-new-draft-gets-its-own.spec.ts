import { say } from '@moonshot-ai/testkit/model';

import { scenario } from '../../support/scenario';

const FIRST = 'Keep a terminal for this session.';
const BUSY = `node -e "console.log('busy-in-the-terminal'); require('net').createServer().listen(0, '127.0.0.1')"`;

scenario(
  'gives a new draft its own shell while the session keeps its terminal, and shows that terminal with its program still running when the user goes back',
  {
    onlyOn: ['desktop'],
    reason: 'Only Desktop has a terminal panel; the terminal UI runs inside a terminal, an ACP editor brings its own, and the web UI cannot start a shell.',
  },
  async ({ product, model }) => {
    model.script(say('Ready.'), say('It is still running.'));
    await product.send(FIRST);
    await product.waitIdle();
    await product.expectReply('Ready.');

    await product.runInTerminal('echo session-line');
    await product.expectTerminal('session-line');
    await product.runInTerminal(BUSY);
    await product.expectTerminal('busy-in-the-terminal');

    await product.newSession();
    await product.runInTerminal('echo draft-line');
    await product.expectTerminal('draft-line');

    await product.openSession(FIRST);
    await product.expectTerminal('session-line');
    await product.expectTerminal('busy-in-the-terminal');
    await product.closeTerminal('cancel');
    await product.send('Is my program still running?');
    await product.waitIdle();
    await product.expectReply('It is still running.');
    await product.closeTerminal('terminate');
  },
);
