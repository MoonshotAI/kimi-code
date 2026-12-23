import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const BLOCK = 'A box of letters. '.repeat(128);

selfTest('submitPastes', {
  positive: {
    'pastes a long text twice and sends both copies in one message': {
      clipboard: true,
      run: async ({ product, model }) => {
        model.script(say('Received.'));
        await product.submitPastes(BLOCK, 2);
        await product.waitIdle();
        await product.expectReply('Received.');
        expect(model.requests('main')[0]?.firstUserText.split('A box of letters.')).toHaveLength(257);
      },
    },
  },
  negative: {
    'refuses a text too short to become a pasted block': {
      clipboard: true,
      run: async ({ product, model }) => {
        model.script(say('Hello.'));
        await expect(product.submitPastes('Small note', 1)).rejects.toThrow('long enough');
        await product.send('Hello.');
        await product.waitIdle();
        await product.expectReply('Hello.');
        expect(model.requests('main')).toHaveLength(1);
      },
    },
  },
});
