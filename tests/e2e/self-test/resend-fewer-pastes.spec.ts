import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const BLOCK = 'A box of letters. '.repeat(16_000);

selfTest('resendFewerPastes', {
  positive: {
    'removes pasted blocks from a message that was not sent and sends the rest': {
      clipboard: true,
      run: async ({ product, model }) => {
        model.script(say('Received.'));
        await product.submitPastes(BLOCK, 10);
        await product.expectNotice('The message exceeds the 8 MB limit');
        await product.resendFewerPastes(1);
        await product.waitIdle();
        await product.expectReply('Received.');
        expect(model.requests('main')).toHaveLength(1);
      },
    },
  },
  negative: {
    'fails when the message input holds no pasted block': {
      clipboard: true,
      run: async ({ product, model }) => {
        model.script(say('Hello.'));
        await expect(product.resendFewerPastes(1)).rejects.toThrow('needs more than 1 pasted block');
        await product.send('Hello.');
        await product.waitIdle();
        await product.expectReply('Hello.');
        expect(model.requests('main')).toHaveLength(1);
      },
    },
  },
});
