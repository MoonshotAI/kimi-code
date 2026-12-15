import { held, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('runShell', {
  positive: {
    'runs one command after another in the workspace and waits for each to finish': {
      workspace: { 'notes.txt': 'written in the workspace\n' },
      run: async ({ product }) => {
        await product.runShell('cat notes.txt');
        await product.expectShellOutput('cat notes.txt', 'written in the workspace');
        await product.runShell('echo started; sleep 1; echo finished');
        await product.expectShellOutput('echo started; sleep 1; echo finished', 'finished');
      },
    },
  },
  negative: {
    'fails while a turn runs': {
      run: async ({ product, model }) => {
        model.script(held('reply', say('The turn is over.')));
        await product.send('Take your time.');
        await model.hold('reply').reached();
        await expect(product.runShell('echo too-early')).rejects.toThrow('runShell() needs an idle product');
        model.hold('reply').release();
        await product.waitIdle();
        await product.expectReply('The turn is over.');
      },
    },
  },
});
