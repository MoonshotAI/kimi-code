import { held, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('pressCtrlC', {
  positive: {
    'stops the command that is running': {
      run: async ({ product, model }) => {
        model.script(held('answer', say('Never shown.')));
        await product.typeCommand("kimi -p 'Take your time.'");
        await model.hold('answer').reached();
        await product.pressCtrlC();
        await product.expectExitCode(130);
        await product.expectNotOnTerminal('Never shown.');
      },
    },
  },
  negative: {
    'fails when no command is running': {
      run: async ({ product, model }) => {
        model.script(say('Already done.'));
        await product.typeCommand("kimi -p 'Be quick.'");
        await product.expectExitCode(0);
        await product.expectOnTerminal('Already done.');
        await expect(product.pressCtrlC()).rejects.toThrow('running');
      },
    },
  },
});
