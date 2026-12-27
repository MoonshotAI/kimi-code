import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('expectWindowTitle', {
  positive: {
    'finds the title the user gave the session in the title of the terminal window': {
      run: async ({ product, model }) => {
        model.script(say('Hello.'));
        await product.send('Hi.');
        await product.waitIdle();
        await product.renameSession('Release checklist');
        await product.expectWindowTitle('Release checklist');
        expect(model.requests('main')).toHaveLength(1);
      },
    },
  },
  negative: {
    'fails for a title the session does not have': {
      run: async ({ product, model }) => {
        model.script(say('Hello.'));
        await product.send('Hi.');
        await product.waitIdle();
        await product.renameSession('Release checklist');
        await expect(product.expectWindowTitle('Holiday plans')).rejects.toThrow('wanted "Holiday plans" in the title of the terminal window');
        await product.expectReply('Hello.');
      },
    },
  },
});
