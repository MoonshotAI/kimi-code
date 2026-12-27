import { held, say } from '@moonshot-ai/testkit/model';

import { BROWSER_PERMISSION, browse, browserDialog, browserElement, browserTab, expect, lastBrowserText, openBrowserPage, scenario } from '../../support/scenario';

scenario(
  'shows the user a confirm the agent opened, refuses other page work until the agent answers it, and the page gets the answer',
  { onlyOn: ['desktop'], reason: 'Only the Desktop app has a built-in browser that agents control.', browserSite: true, config: BROWSER_PERMISSION },
  async ({ product, model, site }) => {
    model.script(
      ...openBrowserPage(`${site.origin}/desk`),
      browse('page.elements.snapshot', browserTab),
      (request) => browse('page.element.click', browserElement(request, 'button', 'Delete draft')),
      (request) => held('dialog-open', browse('page.text.snapshot', browserTab(request), 'DIALOG_OPEN')),
      (request) => browse('page.dialog.respond', { ...browserDialog(request, 'confirm'), accept: true }),
      say('The draft is deleted.'),
    );
    await product.send('Delete the draft on the desk page.');
    const clicked = await model.hold('dialog-open').reached();
    const opened = lastBrowserText(clicked);
    expect(opened, '点击删除后，模型收到对应的点击结果').toContain('operation: page.element.click');
    expect(opened, '模型得知删除确认框已打开且由 agent 回答').toMatch(/^ +dialog-[\w-]+,[\w-]+,confirm,"[^"]+",Delete the draft\?,agent,/m);
    await product.expectPageDialog('Delete the draft?', 'agent');
    expect(site.decisions, '确认框未回答前，页面没有收到删除决定').toEqual([]);

    model.hold('dialog-open').release();
    await product.waitIdle();
    const requests = model.requests('main');
    const refused = lastBrowserText(requests.at(-2)!);
    expect(refused, '确认框未答时，被拒绝的是读取页面文字的操作').toContain('operation: page.text.snapshot');
    expect(refused, '确认框未答时，模型得知页面读取未成功').toContain('ok: false');
    expect(refused, '读取被拒的原因明确是还有对话框未回答').toContain('DIALOG_OPEN');
    const answered = lastBrowserText(requests.at(-1)!);
    expect(answered, '模型收到的是回答删除确认框的操作结果').toContain('operation: page.dialog.respond');
    expect(answered, 'agent 回答确认框的操作成功').toContain('ok: true');
    expect(answered, '模型得知 agent 已确认删除').toContain('outcome: accepted');
    expect(site.decisions, 'agent 确认后，页面只执行一次删除').toEqual(['Draft deleted']);
    await product.expectReply('The draft is deleted.');
  },
);
