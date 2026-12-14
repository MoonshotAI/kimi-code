import { held, say, type ModelRequest } from '@moonshot-ai/testkit/model';

import { BROWSER_PERMISSION, browse, browserElement, browserTab, expect, lastBrowserText, openBrowserPage, scenario } from '../../support/scenario';

const UNSEEN = 'The built-in browser had page dialogs you have not seen';

function dialogReminders(request: ModelRequest): string[] {
  return request.remindersSinceReply.filter((reminder) => reminder.startsWith(UNSEEN));
}

scenario(
  'tells the next turn once about an alert the agent left open, and the turn after the user answers it once that the user accepted it',
  { onlyOn: ['desktop'], reason: 'Only the Desktop app has a built-in browser that agents control.', browserSite: true, config: BROWSER_PERMISSION },
  async ({ product, model, site }) => {
    model.script(
      ...openBrowserPage(`${site.origin}/desk`),
      browse('page.elements.snapshot', browserTab),
      (request) => browse('page.element.click', browserElement(request, 'button', 'Sync in the background')),
      held('last-step', say('Syncing in the background.')),
    );
    await product.send('Sync the desk in the background.');
    await model.hold('last-step').reached();
    await expect.poll(() => site.waiting, { message: '前提：回环站点已收到并挂住后台同步请求' }).toBe(1);
    site.release();
    await product.expectPageDialog('Sync finished', 'agent');
    model.hold('last-step').release();
    await product.waitIdle();
    await product.expectReply('Syncing in the background.');
    await product.expectPageDialog('Sync finished', 'user');

    model.script(say('The sync waits for you.'), say('Nothing new.'));
    await product.send('What is happening on the desk?');
    await product.waitIdle();
    const waiting = dialogReminders(model.requests('main').at(-1)!);
    expect(waiting, '下一回合只提醒一次还有未回答的页面对话框').toHaveLength(1);
    expect(waiting[0], '未回答提醒指出挂着的是同步完成提示框').toContain('- alert "Sync finished" from');
    expect(waiting[0], '未回答提醒说明仍在等待用户到浏览器面板回答').toContain('is still waiting for an answer; the user can answer it in the browser panel.');
    await product.send('Anything else?');
    await product.waitIdle();
    expect(dialogReminders(model.requests('main').at(-1)!), '再下一回合不重复提醒仍挂着的对话框').toEqual([]);
    await product.expectReply('Nothing new.');

    await product.answerPageDialog('Sync finished', 'OK');
    await expect.poll(() => site.decisions, { message: '用户确认后，回环站点收到一次同步确认' }).toEqual(['Sync acknowledged']);
    model.script(browse('browser.activate_tab', browserTab), say('You acknowledged the sync.'), browse('tab.get_state', browserTab), say('Still fine.'));
    await product.send('Go on with the desk.');
    await product.waitIdle();
    const answered = model.requests('main');
    const accepted = dialogReminders(answered.at(-2)!);
    expect(accepted, '用户回答后的下一回合只提醒一次回答结果').toHaveLength(1);
    expect(accepted[0], '回答结果提醒指向原来的同步完成提示框').toContain('- alert "Sync finished" from');
    expect(accepted[0], '回答结果提醒明确说明是用户确认的').toContain(': accepted by the user.');
    expect(lastBrowserText(answered.at(-1)!), '用户确认已通过提醒交付，工具结果不再重复').not.toContain('Sync finished');
    await product.expectReply('You acknowledged the sync.');

    await product.send('And now?');
    await product.waitIdle();
    const later = model.requests('main');
    expect(dialogReminders(later.at(-2)!), '后续回合不再重复提醒用户已确认').toEqual([]);
    expect(lastBrowserText(later.at(-1)!), '后续工具结果也不重复已确认的同步提示框').not.toContain('Sync finished');
    await product.expectReply('Still fine.');
  },
);
