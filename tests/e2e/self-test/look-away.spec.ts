import { held, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('lookAway', {
  positive: {
    'makes the end of a turn ring the terminal': {
      run: async ({ product, model }) => {
        model.script(held('first', say(['Working on the ', 'first answer.']), 1));
        await product.send('Start the first answer.');
        await model.hold('first').reached();
        await product.lookAway();
        model.hold('first').release();
        await product.waitIdle();
        await product.expectNotifications(1);
      },
    },
  },
  negative: {
    'fails once the user has left the product': {
      run: async ({ product, model }) => {
        model.script(say('Hello.'));
        await product.send('Hi.');
        await product.waitIdle();
        await product.expectReply('Hello.');
        await product.exit();
        await expect(product.lookAway()).rejects.toThrow('The CLI exited before');
      },
    },
  },
});
