import { held, say } from '@moonshot-ai/testkit/model';

import { BROWSER_PERMISSION, browse, browserDialog, browserElement, browserTab, expect, lastBrowserText, openBrowserPage, scenario, showsBrowserPage } from '../../support/scenario';

scenario(
  'shows the user where the agent wants to go when an edited page refuses to leave, keeps the edits when the agent stays, and goes there only when the agent leaves',
  { onlyOn: ['desktop'], reason: 'Only the Desktop app has a built-in browser that agents control.', browserSite: true, config: BROWSER_PERMISSION },
  async ({ product, model, site }) => {
    const next = `${site.origin}/next`;
    model.script(
      ...openBrowserPage(`${site.origin}/editor`),
      browse('page.elements.snapshot', browserTab),
      (request) => browse('page.element.type_text', { ...browserElement(request, 'textbox', 'Draft'), text: 'Unsaved notes' }),
      (request) => browse('tab.navigate', { ...browserTab(request), url: next }, 'NAVIGATION_FAILED'),
      (request) => held('asked-to-leave', browse('page.dialog.respond', { ...browserDialog(request, 'beforeunload'), accept: false })),
      browse('page.elements.snapshot', browserTab),
      (request) => browse('tab.navigate', { ...browserTab(request), url: next }, 'NAVIGATION_FAILED'),
      (request) => browse('page.dialog.respond', { ...browserDialog(request, 'beforeunload'), accept: true }),
      browse('tab.wait_for_load', (request) => ({ ...browserTab(request), state: 'complete' })),
      say('You are on the next page now.'),
    );
    await product.send('Write a draft on the editor page, then try to go to the next page.');
    const refused = lastBrowserText(await model.hold('asked-to-leave').reached());
    expect(refused, '有未保存编辑时，模型收到被拦下的导航结果').toContain('operation: tab.navigate');
    expect(refused, '回答离开对话框前，导航没有成功').toContain('ok: false');
    expect(refused, '模型得知离开确认框正在等待 agent 回答').toMatch(/^ +dialog-[\w-]+,[\w-]+,beforeunload,.*,agent,/m);
    await product.expectPageDialog(`Next page: ${next}`, 'agent');

    model.hold('asked-to-leave').release();
    await product.waitIdle();
    const results = model.requests('main').map((request) => request.texts('tool').at(-1) ?? '');
    const answers = results.filter((text) => text.includes('operation: page.dialog.respond'));
    expect(answers, '两次尝试离开都把回答结果交给模型').toHaveLength(2);
    expect(answers[0], '第一次选择停留，模型得知 agent 留在原页').toMatch(/^ +record-[\w-]+,beforeunload,.*,stayed,agent,/m);
    expect(showsBrowserPage('Draft editor')(answers[0]!), '选择停留后，模型看到的仍是编辑页').toBe(true);
    expect(answers[1], '第二次选择离开，模型得知 agent 已离开').toMatch(/^ +record-[\w-]+,beforeunload,.*,left,agent,/m);
    const kept = results.filter((text) => text.includes('operation: page.elements.snapshot')).at(-1)!;
    expect(kept, '选择停留后，草稿的未保存内容仍然保留').toMatch(/^ +e\d+,textbox,Draft,[^,]*,Unsaved notes,/m);
    expect(showsBrowserPage('Next page')(results.at(-1)!), '选择离开后，模型得知下一页已加载完成').toBe(true);
    expect(site.shown, '只在确认离开后导航一次，没有额外加载页面').toEqual(['Draft editor', 'Next page']);
    await product.expectReply('You are on the next page now.');
  },
);
