import { held, say } from '@moonshot-ai/testkit/model';

import { BROWSER_PERMISSION, browse, browserElement, browserTab, expect, lastBrowserText, openBrowserPage, scenario } from '../../support/scenario';

scenario(
  'hands a dialog the agent waits on to the user on Take over and refuses the agent, and treats closing the controlled tab as taking over',
  { onlyOn: ['desktop'], reason: 'Only the Desktop app has a built-in browser that agents control.', browserSite: true, config: BROWSER_PERMISSION },
  async ({ product, model, site }) => {
    model.script(
      ...openBrowserPage(`${site.origin}/desk`),
      browse('page.elements.snapshot', browserTab),
      (request) => browse('page.element.click', browserElement(request, 'button', 'Delete draft')),
      (request) => held('confirm-open', browse('tab.get_state', browserTab(request), 'BROWSER_USER_TAKEOVER')),
      say('The browser is yours.'),
    );
    await product.send('Delete the draft on the desk page.');
    await model.hold('confirm-open').reached();
    await product.expectPageDialog('Delete the draft?', 'agent');
    await product.takeOverBrowser();
    await product.expectPageDialog('Delete the draft?', 'user');
    model.hold('confirm-open').release();
    await product.waitIdle();
    const refused = lastBrowserText(model.requests('main').at(-1)!);
    expect(refused, '接管后被拒绝的是 agent 的标签状态读取').toContain('operation: tab.get_state');
    expect(refused, '接管后，agent 的下一次浏览器操作失败').toContain('ok: false');
    expect(refused, '接管后的失败结果明确告知模型用户已接管').toContain('BROWSER_USER_TAKEOVER');
    expect(site.decisions, '接管本身不会替用户回答删除确认框').toEqual([]);
    await product.answerPageDialog('Delete the draft?', 'OK');
    await expect.poll(() => site.decisions, { message: '接管后用户确认，页面才删除草稿且只删一次' }).toEqual(['Draft deleted']);
    await product.expectReply('The browser is yours.');

    model.script(
      browse('browser.activate_tab', browserTab),
      (request) => browse('page.elements.snapshot', browserTab(request)),
      (request) => browse('page.element.click', browserElement(request, 'button', 'Show status')),
      (request) => held('alert-open', browse('tab.get_state', browserTab(request), 'BROWSER_USER_TAKEOVER')),
      say('You closed the desk.'),
    );
    await product.send('Check the status of the desk.');
    const opened = lastBrowserText(await model.hold('alert-open').reached());
    expect(opened, '前提：点击状态按钮的结果已交给模型').toContain('operation: page.element.click');
    expect(opened, '前提：状态提示框已打开且仍由 agent 控制').toMatch(/^ +dialog-[\w-]+,[\w-]+,alert,"[^"]+",Everything is up to date,agent,/m);
    await product.expectPageDialog('Everything is up to date', 'agent');
    await product.closeBrowserTab('Draft desk');
    model.hold('alert-open').release();
    await product.waitIdle();
    const closed = lastBrowserText(model.requests('main').at(-1)!);
    expect(closed, '关掉受控标签后，标签状态读取被拒绝').toContain('operation: tab.get_state');
    expect(closed, '关掉受控标签后，agent 的后续操作失败').toContain('ok: false');
    expect(closed, '关掉受控标签后，模型得知用户已接管').toContain('BROWSER_USER_TAKEOVER');
    expect(closed, '标签关闭后的结果不再携带旧对话框或提示记录').not.toMatch(/^(?:pendingDialogs|handledDialogs|notices)\b/m);
    await product.expectReply('You closed the desk.');
  },
);
