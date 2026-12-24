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
    expect(model.requests('main'), '量完菜单后输入框照常发消息：主通道只有一个请求').toHaveLength(1);
  },
);

scenario(
  'scales the permission menu cap with Large and Extra Large UI text while keeping Chinese single-line',
  {
    onlyOn: ['desktop', 'web'],
    reason: 'Only Desktop and Web render the composer permission menu as a positioned popup with a pixel width cap.',
  },
  async ({ product, model }) => {
    model.script(say('Font size restored.'));
    await product.setPermissionMode('yolo');
    await product.expectPermissionMenuLayout({ includeChinese: true, fontScale: 'large' });
    await product.expectPermissionMenuLayout({ includeChinese: true, fontScale: 'xlarge' });
    await product.send('Confirm the font size is back to normal.');
    await product.waitIdle();
    await product.expectReply('Font size restored.');
    expect(model.requests('main'), '字号切回后输入框照常发消息：主通道只有一个请求').toHaveLength(1);
  },
);
