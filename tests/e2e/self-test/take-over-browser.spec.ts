import { held, say } from '@moonshot-ai/testkit/model';

import { BROWSER_PERMISSION, browse, browserTab, expect, lastBrowserText, openBrowserPage, selfTest } from '../support/scenario';

selfTest('takeOverBrowser', {
  positive: {
    'presses Take over in the control toolbar and waits for it to disappear': {
      browserSite: true,
      config: BROWSER_PERMISSION,
      run: async ({ product, model, site }) => {
        model.script(
          ...openBrowserPage(`${site.origin}/save`),
          (request) => held('controlled', browse('page.text.snapshot', browserTab(request), 'BROWSER_USER_TAKEOVER')),
          say('The browser is yours.'),
        );
        await product.send('Open the receipt page.');
        await model.hold('controlled').reached();
        await product.takeOverBrowser();
        model.hold('controlled').release();
        await product.waitIdle();
        expect(lastBrowserText(model.requests('main').at(-1)!)).toContain('BROWSER_USER_TAKEOVER');
        await expect(product.takeOverBrowser()).rejects.toThrow('the agent is not in control');
        await product.expectReply('The browser is yours.');
      },
    },
  },
  negative: {
    'fails when no agent control toolbar is shown': {
      run: async ({ product, model }) => {
        await expect(product.takeOverBrowser()).rejects.toThrow('the agent is not in control');
        model.script(say('Ready.'));
        await product.send('Say you are ready.');
        await product.waitIdle();
        await product.expectReply('Ready.');
      },
    },
  },
});
