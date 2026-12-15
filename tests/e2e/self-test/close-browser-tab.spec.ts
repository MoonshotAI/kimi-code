import { say } from '@moonshot-ai/testkit/model';

import { BROWSER_PERMISSION, browse, expect, lastBrowserText, openBrowserPage, selfTest } from '../support/scenario';

selfTest('closeBrowserTab', {
  positive: {
    'presses Close tab on the named browser tab and waits for the tab to go': {
      browserSite: true,
      config: BROWSER_PERMISSION,
      run: async ({ product, model, site }) => {
        model.script(...openBrowserPage(`${site.origin}/desk`), say('The desk is open.'));
        await product.send('Open the desk page.');
        await product.waitIdle();
        await product.expectReply('The desk is open.');
        await product.closeBrowserTab('Draft desk');
        await expect(product.closeBrowserTab('Draft desk')).rejects.toThrow('found 0 panel tabs titled "Draft desk"');
        model.script(browse('browser.get_state'), say('No tab is open.'));
        await product.send('Which browser tabs are open?');
        await product.waitIdle();
        expect(lastBrowserText(model.requests('main').at(-1)!)).not.toContain('Draft desk');
        await product.expectReply('No tab is open.');
      },
    },
  },
  negative: {
    'fails when no panel tab has the title': {
      browserSite: true,
      config: BROWSER_PERMISSION,
      run: async ({ product, model, site }) => {
        model.script(...openBrowserPage(`${site.origin}/desk`), say('The desk is open.'), browse('browser.get_state'), say('The desk is still open.'));
        await product.send('Open the desk page.');
        await product.waitIdle();
        await expect(product.closeBrowserTab('Save receipt')).rejects.toThrow('found 0 panel tabs titled "Save receipt"');
        await product.send('Which browser tabs are open?');
        await product.waitIdle();
        expect(lastBrowserText(model.requests('main').at(-1)!)).toContain('Draft desk');
        await product.expectReply('The desk is still open.');
      },
    },
  },
});
