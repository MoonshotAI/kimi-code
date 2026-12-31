import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest, selfTestCase } from '../support/scenario';

selfTest('releaseServerMessages', {
  positive: {
    'holds what the server sends while the user archives a session and takes that back, and the page catches up once it is let through':
      selfTestCase(
        {
          serverMessagesCanBeHeld: true,
          onlyOn: ['web'],
          reason: 'Only the Web driver sits between the page and the server.',
        },
        async ({ product, model }) => {
          model.script(say('The first answer.'), say('The second answer.'), say('Caught up.'));
          await product.send('Ask the first question.');
          await product.waitIdle();
          await product.newSession();
          await product.send('Ask the second question.');
          await product.waitIdle();
          await product.holdServerMessages();
          await product.archiveSession('Ask the first question.');
          await product.undoArchive();
          await product.releaseServerMessages();
          await product.expectSessions(['Ask the first question.', 'Ask the second question.']);
          await product.send('Did you catch up?');
          await product.waitIdle();
          await product.expectReply('Caught up.');
        },
      ),
  },
  negative: {
    'fails in a scenario that did not ask for it': {
      run: async ({ product, model }) => {
        model.script(say('The only answer.'));
        await product.send('Ask the only question.');
        await product.waitIdle();
        await expect(product.releaseServerMessages()).rejects.toThrow(
          'needs a scenario that sets serverMessagesCanBeHeld',
        );
        await product.expectSessions(['Ask the only question.']);
      },
    },
  },
});
