import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('pickProjectFolder', {
  positive: {
    'cancel keeps the current project usable': {
      run: async ({ product, model }) => {
        model.script(say('Still here.'));
        await product.pickProjectFolder('unused', 'cancel');
        await product.send('Is this project still ready?');
        await product.expectReply('Still here.');
      },
    },
  },
  negative: {
    'rejects a path outside the test workspace before opening the chooser': {
      run: async ({ product, model }) => {
        model.script(say('No change.'));
        await expect(product.pickProjectFolder('../outside', 'select')).rejects.toThrow('one local folder name');
        await product.send('Check this project.');
        await product.expectReply('No change.');
      },
    },
  },
});
