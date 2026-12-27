import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('expectOnTerminal', {
  positive: {
    'finds a reply and what the shell printed after it': {
      run: async ({ product, model }) => {
        model.script(say('The build is green.'));
        await product.typeCommand("kimi -p 'How is the build?' && echo all done");
        await product.expectOnTerminal('• The build is green.');
        await product.expectOnTerminal('all done');
        await product.expectExitCode(0);
      },
    },
  },
  negative: {
    'fails when the text went to a file instead': {
      run: async ({ product, model, workspace }) => {
        model.script(say('The build is green.'));
        await product.typeCommand("kimi -p 'How is the build?' > answer.txt");
        await product.expectExitCode(0);
        await expect(product.expectOnTerminal('The build is green.')).rejects.toThrow('"The build is green." on the terminal');
        await workspace.expectFile('answer.txt', '• The build is green.\n\n');
      },
    },
  },
});
