import { bash, held, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const GATED = "printf 'rea%s\\n' dy; while [ ! -f gate.txt ]; do sleep 0.1; done; printf 'don%s\\n' e";

selfTest('openTask', {
  positive: {
    'opens a running background task beside the conversation and keeps it open until it finishes': {
      run: async ({ product, model, workspace }) => {
        model.script(bash({ command: GATED, description: 'Run the slow build', run_in_background: true }), say('Started it.'), held('notified', say('It finished.')));
        await product.send('Start the slow build in the background.');
        await product.approve();
        await product.waitIdle();
        await product.openTask('Run the slow build');
        await product.expectTaskPanel({ description: 'Run the slow build', output: ['ready'] });
        await workspace.write('gate.txt', '');
        await model.hold('notified').reached();
        model.hold('notified').release();
        await product.waitIdle();
        await product.expectTaskPanel({ description: 'Run the slow build', output: ['ready', 'done'] });
      },
    },
  },
  negative: {
    'fails for a task the task list does not show, even when its name starts another task': {
      run: async ({ product, model, workspace }) => {
        model.script(bash({ command: GATED, description: 'Run the slow build', run_in_background: true }), say('Started it.'));
        await product.send('Start the slow build in the background.');
        await product.approve();
        await product.waitIdle();
        await expect(product.openTask('Run the tests')).rejects.toThrow('found 0 tasks');
        await expect(product.openTask('Run the slow')).rejects.toThrow('found 0 tasks');
        await product.expectTask({ description: 'Run the slow build', status: 'running' });
        model.script(held('notified', say('It finished.')));
        await workspace.write('gate.txt', '');
        await model.hold('notified').reached();
        model.hold('notified').release();
        await product.waitIdle();
        await product.expectReply('It finished.');
      },
    },
  },
});
