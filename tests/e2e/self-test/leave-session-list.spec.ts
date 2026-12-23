import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('leaveSessionList', {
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
    'fails when the session list is not open': {
      run: async ({ product, model }) => {
        model.script(say('Hello.'));
        await product.send('Hi.');
        await product.waitIdle();
        await expect(product.leaveSessionList()).rejects.toThrow('needs the session list open');
        await product.expectReply('Hello.');
      },
    },
  },
});
