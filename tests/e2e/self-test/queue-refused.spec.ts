import { held, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const PROMPT = 'Start the first answer.';
const NEEDS_IDLE = '/new cannot wait in the queue or join the running turn; press Enter to run it';

selfTest('queueRefused', {
  positive: {
    'sees the command stay in the input with the notice that explains why': {
      run: async ({ product, model }) => {
        model.script(held('first', say(['Working on the ', 'first answer.']), 1));
        await product.send(PROMPT);
        await model.hold('first').reached();
        await product.queueRefused('/new', NEEDS_IDLE);
        await product.expectComposer('/new');
        model.hold('first').release();
        await product.waitIdle();
        expect(model.requests('main').map((request) => request.userTextsSinceReply)).toEqual([[PROMPT]]);
        await product.expectReply('Working on the first answer.');
      },
    },
  },
  negative: {
    'fails when no turn is running': {
      run: async ({ product, model }) => {
        await expect(product.queueRefused('/new', NEEDS_IDLE)).rejects.toThrow('needs a running turn');
        model.script(say('Nothing was queued.'));
        await product.send(PROMPT);
        await product.waitIdle();
        await product.expectReply('Nothing was queued.');
      },
    },
    'fails when the product queues what was typed': {
      run: async ({ product, model }) => {
        model.script(held('first', say(['Working on the ', 'first answer.']), 1), say('Queued text answered.'));
        await product.send(PROMPT);
        await model.hold('first').reached();
        await expect(product.queueRefused('/help', NEEDS_IDLE)).rejects.toThrow('the product queued it');
        model.hold('first').release();
        await product.waitIdle();
        expect(model.requests('main').map((request) => request.userTextsSinceReply)).toEqual([[PROMPT], ['/help']]);
        await product.expectReply('Queued text answered.');
      },
    },
    'fails for a plain message, which the product queues': {
      run: async ({ product, model }) => {
        model.script(say('Nothing was queued.'));
        await expect(product.queueRefused('Then answer this.', NEEDS_IDLE)).rejects.toThrow('takes a slash command');
        await product.send(PROMPT);
        await product.waitIdle();
        await product.expectReply('Nothing was queued.');
      },
    },
  },
});
