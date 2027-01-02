import { say } from '@moonshot-ai/testkit/model';

import { BROWSER_PERMISSION, browse, browserTab, expect, openBrowserPage, selfTest, type ScenarioBody } from '../support/scenario';

function probeAfter(change: ScenarioBody<'desktop'>, notifications: string): ScenarioBody<'desktop'> {
  return async (context) => {
    const { product, model, site } = context;
    const probe = `${site.origin}/probe`;
    model.script(...openBrowserPage(probe), say('The probe is open.'));
    await product.send('Open the permission probe.');
    await product.waitIdle();
    await change(context);
    model.script(
      browse('browser.activate_tab', browserTab),
      browse('tab.navigate', (request) => ({ ...browserTab(request), url: probe })),
      browse('tab.wait_for_load', (request) => ({ ...browserTab(request), state: 'complete' })),
      say('The probe reloaded.'),
    );
    await product.send('Reload the probe.');
    await product.waitIdle();
    await expect.poll(() => site.decisions.map((decision) => decision.split(',')[0])).toEqual(['notifications denied', `notifications ${notifications}`]);
    await product.expectReply('The probe reloaded.');
  };
}

selfTest('setSitePermission', {
  positive: {
    'chooses the setting in the site information menu, and the page gets it': {
      browserSite: true,
      config: BROWSER_PERMISSION,
      run: probeAfter(async ({ product }) => {
        await product.setSitePermission('Notifications', 'Allow');
        await expect(product.setSitePermission('Notifications', 'Allow')).rejects.toThrow('found "Notifications" already set to "Allow"; nothing was changed');
      }, 'granted'),
    },
  },
  negative: {
    'fails for a permission the menu does not offer and changes nothing': {
      browserSite: true,
      config: BROWSER_PERMISSION,
      run: probeAfter(async ({ product }) => {
        await expect(product.setSitePermission('Teleport', 'Allow')).rejects.toThrow('found no "Teleport" choice in the site information menu');
      }, 'denied'),
    },
  },
});
