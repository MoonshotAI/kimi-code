import { held, say } from '@moonshot-ai/testkit/model';

import { BROWSER_PERMISSION, browse, browserElement, browserTab, expect, lastBrowserText, openBrowserPage, scenario, showsBrowserPage } from '../../support/scenario';

const LEAVE_WARNING = 'Changes you made may not be saved';

scenario(
  'lets the user choose Leave when the agent goes back from an edited page, and then the tab goes back',
  { onlyOn: ['desktop'], reason: 'Only the Desktop app has a built-in browser that agents control.', browserSite: true, config: BROWSER_PERMISSION },
  async ({ product, model, site }) => {
    model.script(
      ...openBrowserPage(`${site.origin}/save`),
      browse('tab.navigate', (request) => ({ ...browserTab(request), url: `${site.origin}/editor` })),
      browse('tab.wait_for_load', (request) => ({ ...browserTab(request), state: 'complete' })),
      browse('page.elements.snapshot', browserTab),
      (request) => browse('page.element.type_text', { ...browserElement(request, 'textbox', 'Draft'), text: 'Unsaved notes' }),
      browse('tab.go_back', browserTab, 'NAVIGATION_FAILED'),
      (request) => held('asked-to-leave', browse('tab.wait_for_load', { ...browserTab(request), state: 'complete' })),
      say('You left the editor and the tab went back.'),
    );
    await product.send('Write a draft on the editor page, then go back.');
    const refused = lastBrowserText(await model.hold('asked-to-leave').reached());
    expect(refused, '未保存编辑拦住后退，模型收到对应的后退结果').toContain('operation: tab.go_back');
    expect(refused, '用户确认离开前，后退没有成功').toContain('ok: false');
    expect(refused, '模型得知后退触发的离开确认框等待 agent 回答').toMatch(/^ +dialog-[\w-]+,[\w-]+,beforeunload,.*,agent,/m);
    await product.expectPageDialog(LEAVE_WARNING, 'agent');
    expect(site.shown, '用户尚未回答时，页面仍停留在草稿编辑页').toEqual(['Save receipt', 'Draft editor']);
    await product.answerPageDialog(LEAVE_WARNING, 'Leave');
    await expect.poll(() => site.shown, { message: '用户选择离开后，页面真正后退到收据页' }).toEqual(['Save receipt', 'Draft editor', 'Save receipt']);

    model.hold('asked-to-leave').release();
    await product.waitIdle();
    const results = model.requests('main').map((request) => request.texts('tool').at(-1) ?? '');
    expect(results.filter((text) => /^ +record-[\w-]+,beforeunload,.*,left,user,/m.test(text)), '用户选择离开的结果只交给模型一次且标明用户回答').toHaveLength(1);
    expect(showsBrowserPage('Save receipt')(results.at(-1)!), '用户确认离开后，模型得知收据页已加载完成').toBe(true);
    await product.expectReply('You left the editor and the tab went back.');
  },
);
