import { held, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('lookBack', {
  positive: {
    'keeps the terminal quiet when a turn ends in front of the user': {
      run: async ({ product, model }) => {
        model.script(held('first', say(['Working on the ', 'first answer.']), 1));
        await product.send('Start the first answer.');
        await model.hold('first').reached();
        await product.lookAway();
        await product.lookBack();
        model.hold('first').release();
        await product.waitIdle();
        await product.expectNotifications(0);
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
        await expect(product.lookBack()).rejects.toThrow('The CLI exited before');
      },
    },
  },
});
