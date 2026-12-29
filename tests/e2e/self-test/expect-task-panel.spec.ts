import { bash, held, say } from '@moonshot-ai/testkit/model';

import { expect, observedMismatch, selfTest } from '../support/scenario';

const GATED = "printf 'rea%s\\n' dy; while [ ! -f gate.txt ]; do sleep 0.1; done; printf 'don%s\\n' e";

selfTest('expectTaskPanel', {
  positive: {
    'reads the whole output of the open task, before and after it finishes': {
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
    'fails for output the task did not print and for a task that is not open, even when its name starts the open one': {
      run: async ({ product, model, workspace }) => {
        model.script(bash({ command: GATED, description: 'Run the slow build', run_in_background: true }), say('Started it.'));
        await product.send('Start the slow build in the background.');
        await product.approve();
        await product.waitIdle();
        await expect(product.expectTaskPanel({ description: 'Run the slow build', output: ['ready'] })).rejects.toThrow('found no open tab');
        await product.openTask('Run the slow build');
        await expect(product.expectTaskPanel({ description: 'Run the slow', output: ['ready'] })).rejects.toThrow('found no open tab');
        await expect(
          product.expectTaskPanel({ description: 'Run the slow build', output: ['ready', 'done'] }, { against: ['ready'] }),
        ).rejects.toMatchObject(observedMismatch('but the open tab shows ["ready"]'));
        await product.expectTaskPanel({ description: 'Run the slow build', output: ['ready'] });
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
