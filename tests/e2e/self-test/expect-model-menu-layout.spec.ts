import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('expectModelMenuLayout', {
  positive: {
    'passes when the menu fits its width bounds and keeps provider labels clear of model names': {
      onlyOn: ['desktop', 'web'],
      reason: 'Only Desktop and Web render the composer model menu as a positioned DOM popup.',
      run: async ({ product }) => {
        await product.expectModelMenuLayout();
        await product.expectModelMenuLayout({ minWidth: 240, maxWidth: 240, search: 'testkit' });
      },
    },
  },
  negative: {
    'fails when the rendered menu is wider than the expected cap': {
      onlyOn: ['desktop', 'web'],
      reason: 'Only Desktop and Web render the composer model menu as a positioned DOM popup.',
      run: async ({ product, model }) => {
        model.script(say('Still ready.'));
        await expect(product.expectModelMenuLayout({ maxWidth: 200 })).rejects.toThrow('expected the model menu width in [240px, 200px]');
        await product.send('Check the composer still works.');
        await product.waitIdle();
        await product.expectReply('Still ready.');
      },
    },
  },
});
