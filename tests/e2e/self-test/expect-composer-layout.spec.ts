import { bash, held, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const GATED = "printf 'rea%s\\n' dy; while [ ! -f gate.txt ]; do sleep 0.1; done; printf 'don%s\\n' e";

selfTest('expectComposerLayout', {
  positive: {
    'passes below the work pills of a running background task': {
      run: async ({ product, model, workspace }) => {
        model.script(bash({ command: GATED, description: 'Run the slow build', run_in_background: true }), say('Started it.'), held('notified', say('It finished.')));
        await product.send('Start the slow build in the background.');
        await product.approve();
        await product.waitIdle();
        await product.expectTask({ description: 'Run the slow build', status: 'running' });
        await product.expectComposerLayout();
        await workspace.write('gate.txt', '');
        await model.hold('notified').reached();
        model.hold('notified').release();
        await product.waitIdle();
        await product.expectReply('It finished.');
      },
    },
  },
  negative: {
    'fails when no work pills are shown': {
      run: async ({ product, model }) => {
        model.script(say('Nothing runs in the background.'));
        await product.send('Just talk.');
        await product.waitIdle();
        await product.expectReply('Nothing runs in the background.');
        await expect(product.expectComposerLayout()).rejects.toThrow('found no work pills');
      },
    },
  },
});
