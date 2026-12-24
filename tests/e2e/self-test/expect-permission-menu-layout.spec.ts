import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('expectPermissionMenuLayout', {
  positive: {
    'passes when English descriptions wrap within the cap and Chinese descriptions stay on one line': {
      onlyOn: ['desktop', 'web'],
      reason: 'Only Desktop and Web render the composer permission menu as a positioned DOM popup.',
      run: async ({ product }) => {
        await product.expectPermissionMenuLayout({ includeChinese: true });
      },
    },
    'passes at Large UI font size when the cap scales with text': {
      onlyOn: ['desktop', 'web'],
      reason: 'Only Desktop and Web render the composer permission menu as a positioned DOM popup.',
      run: async ({ product }) => {
        await product.expectPermissionMenuLayout({ includeChinese: true, fontScale: 'large' });
      },
    },
  },
  negative: {
    'fails when the rendered menu is wider than the expected cap': {
      onlyOn: ['desktop', 'web'],
      reason: 'Only Desktop and Web render the composer permission menu as a positioned DOM popup.',
      run: async ({ product, model }) => {
        model.script(say('Still ready.'));
        await expect(product.expectPermissionMenuLayout({ maxWidth: 200 })).rejects.toThrow('expected the permission menu width <= 200px');
        await product.send('Check the composer still works.');
        await product.waitIdle();
        await product.expectReply('Still ready.');
      },
    },
    'fails when a larger font size exceeds the Medium 416px bound': {
      onlyOn: ['desktop', 'web'],
      reason: 'Only Desktop and Web render the composer permission menu as a positioned DOM popup.',
      run: async ({ product, model }) => {
        model.script(say('Still ready at normal size.'));
        await expect(product.expectPermissionMenuLayout({ fontScale: 'large', maxWidth: 416 })).rejects.toThrow('expected the permission menu width <= 416px');
        await product.send('Check the composer still works.');
        await product.waitIdle();
        await product.expectReply('Still ready at normal size.');
      },
    },
  },
});
