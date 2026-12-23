import { held, say } from '@moonshot-ai/testkit/model';

import { BROWSER_PERMISSION, browse, browserElement, browserTab, expect, lastBrowserText, openBrowserPage, scenario } from '../../support/scenario';

scenario(
  'taking over mid-turn refuses the next browser action and tells the model',
  { onlyOn: ['desktop'], reason: 'Only the Desktop app has a built-in browser with a takeover toolbar.', browserSite: true, config: BROWSER_PERMISSION },
  async ({ product, model, site }) => {
    model.script(...openBrowserPage(`${site.origin}/save`), browse('page.text.snapshot', browserTab), say('The receipt page is open.'));
    await product.send('Open the receipt page and read it.');
    await product.waitIdle();
    await product.expectReply('The receipt page is open.');
    expect(lastBrowserText(model.requests('main').at(-1)!), '前提：模型已读到保存按钮会把收据送到服务端').toContain('Save sends the receipt to the server.');
    await expect(product.takeOverBrowser(), '回合结束已交还控制，用户无需再接管').rejects.toThrow('the agent is not in control');

    model.script(
      browse('browser.activate_tab', browserTab),
      browse('page.elements.snapshot', browserTab),
      (request) => held('before-save', browse('page.element.click', browserElement(request, 'button', 'Save'), 'BROWSER_USER_TAKEOVER')),
      say('Understood, the browser is yours.'),
    );
    await product.send('Save the receipt.');
    await model.hold('before-save').reached();
    expect(site.saves, '前提：接管前保存动作尚未发生').toBe(0);
    await product.takeOverBrowser();
    model.hold('before-save').release();
    await product.waitIdle();
    const refused = lastBrowserText(model.requests('main').at(-1)!);
    expect(refused, '接管后，模型得知下一次浏览器操作失败').toContain('ok: false');
    expect(refused, '接管后被拒绝的正是待执行的保存点击').toContain('operation: page.element.click');
    expect(refused, '拒绝结果明确告知模型浏览器已被用户接管').toContain('BROWSER_USER_TAKEOVER');
    expect(site.saves, '用户接管后，待执行的保存没有发生').toBe(0);
    await product.expectReply('Understood, the browser is yours.');
  },
);
