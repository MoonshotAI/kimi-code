import { held, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('expectNotifications', {
  positive: {
    'counts the one ring of a turn that ended while the user looked elsewhere': {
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
    'fails when the terminal rang more or less often than expected': {
      run: async ({ product, model }) => {
        model.script(held('first', say(['Working on the ', 'first answer.']), 1));
        await product.send('Start the first answer.');
        await model.hold('first').reached();
        await product.lookAway();
        model.hold('first').release();
        await product.waitIdle();
        await expect(product.expectNotifications(0)).rejects.toThrow('the terminal rang 1 times');
        await expect(product.expectNotifications(2)).rejects.toThrow('the terminal rang 1 times');
        await expect(product.expectNotifications(-1)).rejects.toThrow('needs a whole number');
        await product.expectNotifications(1);
      },
    },
  },
});
