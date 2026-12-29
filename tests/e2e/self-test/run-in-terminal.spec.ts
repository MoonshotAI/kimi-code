import { expect, selfTest } from '../support/scenario';

const BUSY = `node -e "console.log('busy-in-the-terminal'); require('net').createServer().listen(0, '127.0.0.1')"`;

selfTest('runInTerminal', {
  positive: {
    'runs one command after another in a shell that starts in the workspace': {
      workspace: { 'notes.txt': 'written in the workspace\n' },
      run: async ({ product }) => {
        await product.runInTerminal('cat notes.txt');
        await product.expectTerminal('written in the workspace');
        await product.runInTerminal('echo second-command');
        await product.expectTerminal('second-command');
      },
    },
  },
  negative: {
    'fails while a program still runs in the terminal': {
      run: async ({ product }) => {
        await product.runInTerminal(BUSY);
        await product.expectTerminal('busy-in-the-terminal');
        await expect(product.runInTerminal('echo too-early')).rejects.toMatchObject({
          message: expect.stringContaining('runInTerminal() found no shell prompt in the terminal panel'),
          lines: expect.arrayContaining(['busy-in-the-terminal']),
        });
        await product.closeTerminal('terminate');
      },
    },
  },
});
