import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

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
      exceptPlatforms: { win32: 'The sleeping command goes away with the terminal there.' },
      run: async ({ product, model }) => {
        model.script(say('Fine.'));
        await product.typeCommand("nohup sleep 599 > /dev/null 2>&1 & kimi -p 'All good?'; sleep 1");
        await product.expectStartedProcess('sleep 599');
        await expect(product.expectExitCode(0)).rejects.toThrow('left processes');
        await product.expectOnTerminal('Fine.');
      },
    },
  },
});
