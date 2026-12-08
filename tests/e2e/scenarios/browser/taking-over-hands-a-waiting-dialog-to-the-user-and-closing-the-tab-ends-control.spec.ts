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
      (request) => held('confirm-open', browse('tab.get_state', browserTab(request))),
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
    expect(refused).toContain('operation: tab.get_state');
    expect(refused).toContain('ok: false');
    expect(refused).toContain('BROWSER_USER_TAKEOVER');
    expect(site.decisions).toEqual([]);
    await product.answerPageDialog('Delete the draft?', 'OK');
    await expect.poll(() => site.decisions).toEqual(['Draft deleted']);
    await product.expectReply('The browser is yours.');

    model.script(
      browse('browser.activate_tab', browserTab),
      (request) => browse('page.elements.snapshot', browserTab(request)),
      (request) => browse('page.element.click', browserElement(request, 'button', 'Show status')),
      (request) => held('alert-open', browse('tab.get_state', browserTab(request))),
      say('You closed the desk.'),
    );
    await product.send('Check the status of the desk.');
    const opened = lastBrowserText(await model.hold('alert-open').reached());
    expect(opened).toContain('operation: page.element.click');
    expect(opened).toMatch(/^ +dialog-[\w-]+,[\w-]+,alert,"[^"]+",Everything is up to date,agent,/m);
    await product.expectPageDialog('Everything is up to date', 'agent');
    await product.closeBrowserTab('Draft desk');
    model.hold('alert-open').release();
    await product.waitIdle();
    const closed = lastBrowserText(model.requests('main').at(-1)!);
    expect(closed).toContain('operation: tab.get_state');
    expect(closed).toContain('ok: false');
    expect(closed).toContain('BROWSER_USER_TAKEOVER');
    expect(closed).not.toMatch(/^(?:pendingDialogs|handledDialogs|notices)\b/m);
    await product.expectReply('You closed the desk.');
  },
);
