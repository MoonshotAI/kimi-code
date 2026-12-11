import { held, say } from '@moonshot-ai/testkit/model';

import { BROWSER_PERMISSION, browse, browserElement, browserTab, expect, lastBrowserText, openBrowserPage, scenario } from '../../support/scenario';

scenario(
  'passes the user answer to a dialog the agent waits on to the page and to the agent: Cancel on a confirm, and OK on an alert that opened between two agent steps',
  { onlyOn: ['desktop'], reason: 'Only the Desktop app has a built-in browser that agents control.', browserSite: true, config: BROWSER_PERMISSION },
  async ({ product, model, site }) => {
    model.script(
      ...openBrowserPage(`${site.origin}/desk`),
      browse('page.elements.snapshot', browserTab),
      (request) => browse('page.element.click', browserElement(request, 'button', 'Delete draft')),
      (request) => held('confirm-open', browse('tab.get_state', browserTab(request))),
      say('You kept the draft.'),
    );
    await product.send('Delete the draft on the desk page.');
    await model.hold('confirm-open').reached();
    await product.expectPageDialog('Delete the draft?', 'agent');
    await product.answerPageDialog('Delete the draft?', 'Cancel');
    await expect.poll(() => site.decisions, { message: '用户取消删除后，页面只收到一次保留草稿的决定' }).toEqual(['Draft kept']);
    model.hold('confirm-open').release();
    await product.waitIdle();
    const kept = lastBrowserText(model.requests('main').at(-1)!);
    expect(kept, '用户取消的结果随下一次标签状态交给模型').toContain('operation: tab.get_state');
    expect(kept, '模型得知删除确认框是由用户取消的且只记录一次').toMatch(/^handledDialogs\[1\]\{[^}]+\}:\r?\n +record-[\w-]+,confirm,"[^"]+",Delete the draft\?,dismissed,user,/m);
    await product.expectReply('You kept the draft.');

    model.script(
      browse('browser.activate_tab', browserTab),
      (request) => browse('page.elements.snapshot', browserTab(request)),
      (request) => browse('page.element.click', browserElement(request, 'button', 'Sync in the background')),
      (request) => held('sync-started', browse('tab.get_state', browserTab(request))),
      say('The sync finished and you acknowledged it.'),
    );
    await product.send('Sync the desk in the background.');
    await model.hold('sync-started').reached();
    await expect.poll(() => site.waiting, { message: '前提：回环站点已挂住同步请求，尚未弹出提示框' }).toBe(1);
    site.release();
    await product.expectPageDialog('Sync finished', 'agent');
    await product.answerPageDialog('Sync finished', 'OK');
    await expect.poll(() => site.decisions, { message: '用户确认同步完成后，页面收到一次确认且未删除草稿' }).toEqual(['Draft kept', 'Sync acknowledged']);
    model.hold('sync-started').release();
    await product.waitIdle();
    const acknowledged = lastBrowserText(model.requests('main').at(-1)!);
    expect(acknowledged, '模型得知同步提示框是由用户确认的且只记录一次').toMatch(/^handledDialogs\[1\]\{[^}]+\}:\r?\n +record-[\w-]+,alert,"[^"]+",Sync finished,accepted,user,/m);
    await product.expectReply('The sync finished and you acknowledged it.');
  },
);
