import { scenario } from '../../support/scenario';

const BUSY = `node -e "console.log('busy-in-the-terminal'); require('net').createServer().listen(0, '127.0.0.1')"`;

scenario(
  'runs commands in a shell that starts in the workspace, asks before it ends a running program, keeps the program on Cancel and ends it on Terminate',
  {
    onlyOn: ['desktop'],
    reason: 'Only Desktop has a terminal panel; the terminal UI runs inside a terminal, an ACP editor brings its own, and the web UI cannot start a shell.',
    workspace: { 'notes.txt': 'written in the workspace\n' },
  },
  async ({ product }) => {
    await product.runInTerminal('cat notes.txt');
    await product.expectTerminal('written in the workspace');

    await product.runInTerminal(BUSY);
    await product.expectTerminal('busy-in-the-terminal');
    await product.closeTerminal('cancel');
    await product.expectTerminal('busy-in-the-terminal');
    await product.closeTerminal('terminate');

    await product.runInTerminal('echo a-fresh-shell');
    await product.expectTerminal('a-fresh-shell');
    await product.closeTerminal();
  },
);
