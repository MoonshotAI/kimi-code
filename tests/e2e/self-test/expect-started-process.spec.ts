import { bash, held, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const STOP_AT_ONCE = { config: { extra: { task: { print_wait_ceiling_s: 1 } } } } as const;

selfTest('expectStartedProcess', {
  positive: {
    'finds a background command that kimi started': {
      ...STOP_AT_ONCE,
      run: async ({ product, model }) => {
        model.script(bash({ command: 'sleep 600', description: 'Long wait', run_in_background: true }), held('answer', say('Waiting.')));
        model.lane('main').unscripted({ reply: say('Stopped.') });
        await product.typeCommand("kimi -p 'Wait in the background.'");
        await model.hold('answer').reached();
        await product.expectStartedProcess('sleep 600');
        model.hold('answer').release();
        await product.expectExitCode(0);
        await product.expectOnTerminal('Waiting.');
      },
    },
  },
  negative: {
    'fails when the command ended without starting it': {
      run: async ({ product, model }) => {
        model.script(say('Nothing to start.'));
        await product.typeCommand("kimi -p 'Just answer.'");
        await expect(product.expectStartedProcess('sleep 600')).rejects.toThrow('"sleep 600" among the processes');
        await product.expectExitCode(0);
        await product.expectOnTerminal('Nothing to start.');
      },
    },
  },
});
