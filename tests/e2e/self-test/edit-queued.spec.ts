import { held, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('editQueued', {
  positive: {
    'takes the last queued message back, adds to it and queues it again': {
      run: async ({ product, model }) => {
        model.script(held('first', say(['Working on the ', 'first answer.']), 1), say('Queued message answered.'));
        await product.send('Start the first answer.');
        await model.hold('first').reached();
        await product.queue('Then answer this');
        await product.editQueued('Then answer this', ' in one line.');
        model.hold('first').release();
        await product.waitIdle();
        expect(model.requests('main').map((request) => request.userTextsSinceReply)).toEqual([['Start the first answer.'], ['Then answer this in one line.']]);
        await product.expectReply('Queued message answered.');
      },
    },
  },
  negative: {
    'fails when no turn runs, and for a message that is not in the queue': {
      run: async ({ product, model }) => {
        await expect(product.editQueued('Then this.', ' Now.')).rejects.toThrow('needs a running turn');
        model.script(held('first', say(['Working on the ', 'first answer.']), 1));
        await product.send('Start the first answer.');
        await model.hold('first').reached();
        await expect(product.editQueued('Queue one.', ' Now.')).rejects.toThrow('the queue holds []');
        model.hold('first').release();
        await product.waitIdle();
        expect(model.requests('main')).toHaveLength(1);
        await product.expectReply('Working on the first answer.');
      },
    },
    'fails on the terminal UI for a message that is not the last one queued': {
      onlyOn: ['tui'],
      reason: 'The up key of the terminal UI takes back the last queued message; Desktop and Web take back the one the user clicks.',
      run: async ({ product, model }) => {
        model.script(held('first', say(['Working on the ', 'first answer.']), 1), say('One.'), say('Two.'));
        await product.send('Start the first answer.');
        await model.hold('first').reached();
        await product.queue('Queue one.');
        await product.queue('Queue two.');
        await expect(product.editQueued('Queue one.', ' Now.')).rejects.toThrow('to be the last message in the queue');
        model.hold('first').release();
        await product.waitIdle();
        expect(model.requests('main').map((request) => request.userTextsSinceReply)).toEqual([['Start the first answer.'], ['Queue one.'], ['Queue two.']]);
        await product.expectReply('Two.');
      },
    },
  },
});
