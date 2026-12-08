import { say } from '@moonshot-ai/testkit/model';

import { BROWSER_PERMISSION, browse, browserElement, browserTab, expect, openBrowserPage, scenario } from '../../support/scenario';

const FRESH = 'notifications denied, location denied, cookie "", stored null';
const STORED = 'notifications granted, location denied, cookie "crew=seven", stored centrifuge seal';
const CLEARED = 'notifications granted, location denied, cookie "", stored null';
const ASKED = 'asked: notifications granted, location error 1';

scenario(
  'gives the page the site permissions the user set in the address bar, clears its cookies and storage but keeps those permissions when the user deletes the site data, and keeps all of it after a restart',
  { onlyOn: ['desktop'], reason: 'Only the Desktop app has a built-in browser with site settings.', browserSite: true, config: BROWSER_PERMISSION },
  async ({ product, model, site }) => {
    const probe = `${site.origin}/probe`;
    model.script(
      ...openBrowserPage(probe),
      browse('page.elements.snapshot', browserTab),
      (request) => browse('page.element.click', browserElement(request, 'button', 'Store site data')),
      say('The probe stored its data.'),
    );
    await product.send('Open the permission probe and store its data.');
    await product.waitIdle();
    await expect.poll(() => site.decisions).toEqual([FRESH, 'Site data stored']);

    await product.setSitePermission('Notifications', 'Allow');
    await product.setSitePermission('Location', 'Block');
    model.script(
      browse('browser.activate_tab', browserTab),
      browse('tab.navigate', (request) => ({ ...browserTab(request), url: probe })),
      browse('tab.wait_for_load', (request) => ({ ...browserTab(request), state: 'complete' })),
      browse('page.elements.snapshot', browserTab),
      (request) => browse('page.element.click', browserElement(request, 'button', 'Ask for permissions')),
      say('The probe asked for permissions again.'),
    );
    await product.send('Reload the probe and ask for permissions.');
    await product.waitIdle();
    await expect.poll(() => site.decisions.slice(2)).toEqual([STORED, ASKED]);

    await product.deleteSiteData();
    await expect.poll(() => site.decisions.slice(4)).toEqual([CLEARED]);

    await product.restart();
    model.script(
      ...openBrowserPage(probe),
      browse('page.elements.snapshot', browserTab),
      (request) => browse('page.element.click', browserElement(request, 'button', 'Ask for permissions')),
      say('The probe asked for permissions after the restart.'),
    );
    await product.send('Open the probe again and ask for permissions.');
    await product.waitIdle();
    await expect.poll(() => site.decisions.slice(5)).toContain(ASKED);
    const afterRestart = site.decisions.slice(5);
    expect(afterRestart).toContain(CLEARED);
    expect(afterRestart.filter((decision) => decision !== CLEARED && decision !== ASKED)).toEqual([]);
    await product.expectReply('The probe asked for permissions after the restart.');
  },
);
