import { expect, selfTest } from '../support/scenario';

const BUSY = `node -e "console.log('busy-in-the-terminal'); require('net').createServer().listen(0, '127.0.0.1')"`;

selfTest('closeTerminal', {
  positive: {
    'keeps a running program on Cancel, ends it on Terminate and closes an idle shell without asking': {
      run: async ({ product }) => {
        await product.runInTerminal(BUSY);
        await product.expectTerminal('busy-in-the-terminal');
        await product.closeTerminal('cancel');
        await product.expectTerminal('busy-in-the-terminal');
        await product.closeTerminal('terminate');
        await product.runInTerminal('echo idle-shell');
        await product.expectTerminal('idle-shell');
        await product.closeTerminal();
      },
    },
  },
  negative: {
    'fails when the product asks and when it does not, against the answer given': {
      run: async ({ product }) => {
        await product.runInTerminal('echo idle-shell');
        await product.expectTerminal('idle-shell');
        await expect(product.closeTerminal('terminate')).rejects.toThrow('closed the tab without asking');
        await product.runInTerminal(BUSY);
        await product.expectTerminal('busy-in-the-terminal');
        await expect(product.closeTerminal()).rejects.toThrow('found a program running in the terminal');
        await product.expectTerminal('busy-in-the-terminal');
        await product.closeTerminal('terminate');
      },
    },
  },
});
