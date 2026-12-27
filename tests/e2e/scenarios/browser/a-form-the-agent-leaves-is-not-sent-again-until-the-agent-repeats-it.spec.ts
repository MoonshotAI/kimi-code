import { held, say } from '@moonshot-ai/testkit/model';

import { BROWSER_PERMISSION, browse, browserDialog, browserElement, browserTab, expect, openBrowserPage, scenario, showsBrowserPage } from '../../support/scenario';

const REPEAT_FORM = 'This page was submitting a form. After you choose Leave, submit it again.';

scenario(
  'does not send a form again when the agent leaves the edited page that held it, and sends it once when the agent submits it again',
  { onlyOn: ['desktop'], reason: 'Only the Desktop app has a built-in browser that agents control.', browserSite: true, config: BROWSER_PERMISSION },
  async ({ product, model, site }) => {
    model.script(
      ...openBrowserPage(`${site.origin}/form`),
      browse('page.elements.snapshot', browserTab),
      (request) => browse('page.element.type_text', { ...browserElement(request, 'textbox', 'Comment'), text: 'Looks good' }),
      browse('page.elements.snapshot', browserTab),
      (request) => browse('page.element.click', browserElement(request, 'button', 'Send feedback')),
      (request) => held('asked-to-leave', browse('page.dialog.get', browserTab(request))),
      (request) => browse('page.dialog.respond', { ...browserDialog(request, 'beforeunload'), accept: true }),
      browse('page.elements.snapshot', browserTab),
      (request) => browse('page.element.click', browserElement(request, 'button', 'Send feedback')),
      (request) => held('sent-again', browse('tab.wait_for_load', { ...browserTab(request), state: 'complete' })),
      say('Your feedback is sent.'),
    );
    await product.send('Send "Looks good" on the feedback form.');
    await model.hold('asked-to-leave').reached();
    await product.expectPageDialog(REPEAT_FORM, 'agent');
    expect(site.feedback, '离开对话框未答时，回环站点没有收到表单').toBe(0);

    model.hold('asked-to-leave').release();
    await model.hold('sent-again').reached();
    await expect.poll(() => site.shown, { message: '再次点击提交后，页面才从表单进入提交成功页' }).toEqual(['Feedback form', 'Feedback sent']);
    model.hold('sent-again').release();
    await product.waitIdle();
    const results = model.requests('main').map((request) => request.texts('tool').at(-1) ?? '');
    const left = results.find((text) => text.includes('operation: page.dialog.respond'))!;
    expect(left, '模型得知 agent 已允许离开表单页').toMatch(/^ +record-[\w-]+,beforeunload,.*,accepted,agent,/m);
    expect(left, '离开获准后，工具提示模型重新提交表单').toContain('Leaving the page is allowed now; repeat the action that navigates away.');
    expect(showsBrowserPage('Feedback form')(left), '仅允许离开后仍在表单页，没有自动重发').toBe(true);
    const kept = results.filter((text) => text.includes('operation: page.elements.snapshot')).at(-1)!;
    expect(kept, '重新提交前，表单里仍保留用户填写的内容').toMatch(/^ +e\d+,textbox,Comment,[^,]*,Looks good,/m);
    expect(showsBrowserPage('Feedback sent')(results.at(-1)!), '重新提交后，模型得知提交成功页已加载完成').toBe(true);
    expect(site.feedback, '重新提交后，回环站点只收到一次表单').toBe(1);
    await product.expectReply('Your feedback is sent.');
  },
);
