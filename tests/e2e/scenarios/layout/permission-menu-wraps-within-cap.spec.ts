import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'keeps the permission menu within its width cap with aligned wrapping and single-line Chinese descriptions',
  {
    onlyOn: ['desktop', 'web'],
    reason: 'Only Desktop and Web render the composer permission menu as a positioned popup with a pixel width cap.',
  },
  async ({ product, model }) => {
    model.script(say('Permission mode updated.'));
    await product.setPermissionMode('yolo');
    await product.expectPermissionMenuLayout();
    await product.setPermissionMode('auto');
    await product.expectPermissionMenuLayout({ includeChinese: true });
    await product.send('Confirm the permission mode.');
    await product.waitIdle();
    await product.expectReply('Permission mode updated.');
    expect(model.requests('main')).toHaveLength(1);
  },
);
