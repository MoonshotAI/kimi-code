import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const COMMAND = 'echo first-line; echo second-line';

selfTest('expectShellOutput', {
  positive: {
    'finds each line of a command the user ran, also after a restart': {
      run: async ({ product, model }) => {
        model.script(say('Hello there.'), say('Still here.'));
        await product.send('Hello.');
        await product.waitIdle();
        await product.expectReply('Hello there.');
        await product.runShell(COMMAND);
        await product.expectShellOutput(COMMAND, 'first-line');
        await product.expectShellOutput(COMMAND, 'second-line');
        await product.restart();
        await product.expectShellOutput(COMMAND, 'second-line');
        await product.send('Are you there?');
        await product.waitIdle();
        await product.expectReply('Still here.');
      },
    },
  },
  negative: {
    'fails for a line the output does not have and for a command the user did not run': {
      run: async ({ product }) => {
        await product.runShell('echo only-this');
        await expect(product.expectShellOutput('echo only-this', 'something-else')).rejects.toThrow('expectShellOutput() found no line "something-else" in the output of "echo only-this": its output shows:\nonly-this');
        await expect(product.expectShellOutput('echo never-ran', 'only-this')).rejects.toThrow('the conversation shows no shell command "echo never-ran"');
        await product.expectShellOutput('echo only-this', 'only-this');
      },
    },
  },
});
