import { say } from '@moonshot-ai/testkit/model';

import { expect, OUTLIVES_THE_TERMINAL, selfTest } from '../support/scenario';

selfTest('expectExitCode', {
  positive: {
    'reads the exit code of the whole line': {
      run: async ({ product, model }) => {
        model.script(say('Fine.'));
        await product.typeCommand("kimi -p 'All good?' && exit 3");
        await product.expectExitCode(3);
        await product.expectOnTerminal('Fine.');
      },
    },
  },
  negative: {
    'fails when the command ended with another code': {
      run: async ({ product, model }) => {
        model.script(say('Fine.'));
        await product.typeCommand("kimi -p 'All good?'");
        await expect(product.expectExitCode(1)).rejects.toThrow('ended with exit code 0, expected 1');
        await product.expectOnTerminal('Fine.');
      },
    },
    'fails when a process the command started outlives it': {
      run: async ({ product, model }) => {
        model.script(say('Fine.'));
        await product.typeCommand(`${OUTLIVES_THE_TERMINAL.line} & kimi -p 'All good?'; sleep 1`);
        await product.expectStartedProcess(OUTLIVES_THE_TERMINAL.shows);
        await expect(product.expectExitCode(0)).rejects.toThrow('left processes');
        await product.expectOnTerminal('Fine.');
      },
    },
  },
});
