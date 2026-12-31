import { held, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';


selfTest('stopByKey', {
  positive: {
    'stops a running turn with Esc pressed twice': {
      run: async ({ product, model }) => {
        model.script(held('slow', say(['Starting. ', 'The end.']), 1));
        await product.send('Take your time.');
        await model.hold('slow').reached();
        await product.stopByKey();
        await product.expectStopped();
      },
    },
  },
  negative: {
    'fails when no turn is running': {
      run: async ({ product, model }) => {
        model.script(say('Finished.'));
        await product.send('Be quick.');
        await product.waitIdle();
        await expect(product.stopByKey()).rejects.toThrow('needs a running turn');
        await product.expectReply('Finished.');
        expect(model.requests('main')).toHaveLength(1);
      },
    },
  },
});
