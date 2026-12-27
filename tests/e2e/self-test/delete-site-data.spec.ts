import { say } from '@moonshot-ai/testkit/model';

import { BROWSER_PERMISSION, browse, browserElement, browserTab, expect, openBrowserPage, selfTest } from '../support/scenario';

selfTest('deleteSiteData', {
  positive: {
    'deletes the cookies and local data of the page in the browser panel after the product asks': {
      browserSite: true,
      config: BROWSER_PERMISSION,
      run: async ({ product, model, site }) => {
        model.script(
          ...openBrowserPage(`${site.origin}/probe`),
          browse('page.elements.snapshot', browserTab),
          (request) => browse('page.element.click', browserElement(request, 'button', 'Store site data')),
          say('The probe stored its data.'),
        );
        await product.send('Open the permission probe and store its data.');
        await product.waitIdle();
        await expect.poll(() => site.decisions).toEqual(['notifications denied, location denied, cookie "", stored null', 'Site data stored']);
        await product.deleteSiteData();
        await expect.poll(() => site.decisions.slice(2)).toEqual(['notifications denied, location denied, cookie "", stored null']);
        await product.expectReply('The probe stored its data.');
      },
    },
  },
  negative: {
    'fails when the browser panel shows no web page': {
      config: BROWSER_PERMISSION,
      run: async ({ product, model }) => {
        model.script(say('Hello.'));
        await product.send('Say hello.');
        await product.waitIdle();
        await expect(product.deleteSiteData()).rejects.toThrow('needs a web page open in the browser panel');
        await product.expectReply('Hello.');
      },
    },
  },
});
