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
    expect(lastBrowserText(model.requests('main').at(-1)!)).toContain('Save sends the receipt to the server.');
    await expect(product.takeOverBrowser()).rejects.toThrow('the agent is not in control');

    model.script(
      browse('browser.activate_tab', browserTab),
      browse('page.elements.snapshot', browserTab),
      (request) => held('before-save', browse('page.element.click', browserElement(request, 'button', 'Save'))),
      say('Understood, the browser is yours.'),
    );
    await product.send('Save the receipt.');
    await model.hold('before-save').reached();
    expect(site.saves).toBe(0);
    await product.takeOverBrowser();
    model.hold('before-save').release();
    await product.waitIdle();
    const refused = lastBrowserText(model.requests('main').at(-1)!);
    expect(refused).toContain('ok: false');
    expect(refused).toContain('operation: page.element.click');
    expect(refused).toContain('BROWSER_USER_TAKEOVER');
    expect(site.saves).toBe(0);
    await product.expectReply('Understood, the browser is yours.');
  },
);
