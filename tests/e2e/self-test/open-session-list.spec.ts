import { held, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('openSessionList', {
  positive: {
    'opens the session list over the conversation and closes it again': {
      run: async ({ product, model }) => {
        model.script(say('Hello.'), say('Welcome back.'));
        await product.send('Hi.');
        await product.waitIdle();
        await product.openSessionList();
        await product.leaveSessionList();
        await product.expectReply('Hello.');
        await product.send('Back again.');
        await product.waitIdle();
        await product.expectReply('Welcome back.');
        expect(model.requests('main')).toHaveLength(2);
      },
    },
  },
  negative: {
    'fails while a turn is running': {
      run: async ({ product, model }) => {
        model.script(held('reply', say('Hello.')));
        await product.send('Hi.');
        await model.hold('reply').reached();
        await expect(product.openSessionList()).rejects.toThrow('needs an idle product');
        model.hold('reply').release();
        await product.waitIdle();
        await product.expectReply('Hello.');
      },
    },
  },
});
