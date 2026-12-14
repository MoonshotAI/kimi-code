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
    await expect.poll(() => site.decisions, { message: '前提：页面初始无授权和数据，并成功写入站点数据' }).toEqual([FRESH, 'Site data stored']);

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
    await expect.poll(() => site.decisions.slice(2), { message: '重载后页面实际收到通知授权与定位拒绝，数据仍在' }).toEqual([STORED, ASKED]);

    await product.deleteSiteData();
    await expect.poll(() => site.decisions.slice(4), { message: '删除站点数据后，存储已清空而权限保留' }).toEqual([CLEARED]);

    await product.restart();
    model.script(
      ...openBrowserPage(probe),
      browse('page.elements.snapshot', browserTab),
      (request) => browse('page.element.click', browserElement(request, 'button', 'Ask for permissions')),
      say('The probe asked for permissions after the restart.'),
    );
    await product.send('Open the probe again and ask for permissions.');
    await product.waitIdle();
    await expect.poll(() => site.decisions.slice(5), { message: '重启后实际请求权限，通知仍获准而定位仍被拒' }).toContain(ASKED);
    const afterRestart = site.decisions.slice(5);
    expect(afterRestart, '重启后页面存储仍为空，权限设置仍保留').toContain(CLEARED);
    expect(afterRestart.filter((decision) => decision !== CLEARED && decision !== ASKED), '重启后页面只报告清空状态和预期的权限结果').toEqual([]);
    await product.expectReply('The probe asked for permissions after the restart.');
  },
);
