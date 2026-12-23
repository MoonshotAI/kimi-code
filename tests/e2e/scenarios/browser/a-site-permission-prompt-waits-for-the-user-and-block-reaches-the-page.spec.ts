import { held, say } from '@moonshot-ai/testkit/model';

import { BROWSER_PERMISSION, browse, browserElement, browserTab, expect, lastBrowserText, openBrowserPage, scenario } from '../../support/scenario';

scenario(
  'shows the user a location request the page made under agent control, makes the agent wait for the user, and gives the page the user’s Block',
  { onlyOn: ['desktop'], reason: 'Only the Desktop app has a built-in browser that agents control.', browserSite: true, config: BROWSER_PERMISSION },
  async ({ product, model, site }) => {
    const prompt = `Allow ${site.origin} to use Location?`;
    model.script(
      ...openBrowserPage(`${site.origin}/places`),
      browse('page.elements.snapshot', browserTab),
      (request) => browse('page.element.click', browserElement(request, 'button', 'Share location')),
      (request) => held('location-asked', browse('page.elements.snapshot', browserTab(request))),
      (request) => browse('page.element.hover', browserElement(request, 'button', 'Share screen'), 'WAITING_FOR_USER'),
      (request) => held('waiting-for-user', browse('page.elements.snapshot', browserTab(request))),
      say('You blocked the location request, so I cannot find the nearest store.'),
    );
    await product.send('Find the nearest store on the store finder page.');
    await model.hold('location-asked').reached();
    await product.expectPageDialog(prompt, 'user');
    model.hold('location-asked').release();

    const waiting = lastBrowserText(await model.hold('waiting-for-user').reached());
    expect(waiting, '等待定位授权的结果对应 agent 的悬停操作').toContain('operation: page.element.hover');
    expect(waiting, '定位权限未答时，模型得知必须等待用户').toContain('WAITING_FOR_USER');
    expect(waiting, '等待提示说明卡住的是网站定位权限').toContain('site permission prompt (location)');
    expect(site.decisions, '用户未回答前，页面没有收到权限决定').toEqual([]);
    await product.answerPageDialog(prompt, 'Block');
    await expect.poll(() => site.decisions, { message: '用户阻止定位后，页面收到权限拒绝错误' }).toEqual(['Location error 1']);
    model.hold('waiting-for-user').release();
    await product.waitIdle();
    expect(lastBrowserText(model.requests('main').at(-1)!), '用户拒绝定位后，读取页面快照仍然成功').toMatch(/^ok: true\r?$/m);
    await product.expectReply('You blocked the location request, so I cannot find the nearest store.');
  },
);
