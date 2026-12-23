import { bash, held, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const COMMAND = "printf 'x\\n' > marker.txt";

selfTest('interrupt', {
  positive: {
    'stops the running turn with Ctrl+C': {
      run: async ({ product, model }) => {
        model.script(held('first', say(['Working on the ', 'first answer.']), 1));
        await product.send('Start the first answer.');
        await model.hold('first').reached();
        await product.interrupt();
        await product.waitIdle();
        model.hold('first').release();
        await product.expectStopped();
        expect(model.requests('main').map((request) => request.state)).toEqual(['aborted']);
      },
    },
  },
  negative: {
    'fails when no turn runs and while an approval is pending': {
      run: async ({ product, model }) => {
        await expect(product.interrupt()).rejects.toThrow('needs a running turn');
        model.script(bash(COMMAND), say('I did not run it.'));
        await product.send('Run it.');
        await product.expectApproval({ name: 'Bash', target: COMMAND });
        await expect(product.interrupt()).rejects.toThrow('while an approval is pending');
        await product.reject();
        await product.waitIdle();
        await product.expectReply('I did not run it.');
      },
    },
  },
});
