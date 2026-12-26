import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const globalText = 'Format times using the Helsinki time zone.\n';
const draft = 'Format times using the Toronto time zone.\n';
const local = 'Call this project Amber Lake.\n';

scenario(
  'uses the saved global instructions in a new session after discarding another draft and restarting',
  {
    onlyOn: ['desktop', 'web'],
    reason: 'Only the window clients offer the global AGENTS.md editor in Settings.',
    workspace: { 'AGENTS.md': local },
  },
  async ({ product, model, workspace, expectGlobalInstructions }) => {
    model.script(say('The schedule is ready.'), say('The original schedule is complete.'), say('Here is the revised schedule.'));
    await product.send('Check the schedule.');
    await product.waitIdle();
    await product.expectReply('The schedule is ready.');
    const initial = model.requests('main')[0]?.remindersSinceReply.join('\n');
    expect(initial, '项目指令已生效').toContain(local.trim());
    expect(initial, '保存前没有全局指令').not.toContain(globalText.trim());

    await product.editGlobalInstructions('', globalText, 'save');
    await expectGlobalInstructions(globalText);
    await product.editGlobalInstructions(globalText, draft, 'discard');
    await expectGlobalInstructions(globalText);
    await workspace.expectFile('AGENTS.md', local);

    await product.restart();
    await product.send('Is the original schedule complete?');
    await product.waitIdle();
    await product.expectReply('The original schedule is complete.');
    expect(model.requests('main')[1]?.texts('assistant'), '重启后能接着原问题讨论').toContain('The schedule is ready.');
    await product.newSession();
    await product.send('Prepare an updated schedule.');
    await product.waitIdle();
    await product.expectReply('Here is the revised schedule.');
    const requests = model.requests('main');
    expect(requests, '设置、重启和新建会话不产生额外模型请求').toHaveLength(3);
    expect(requests[2]?.texts('assistant'), '新会话没有上一段对话的回答').toEqual([]);
    const given = requests[2]?.remindersSinceReply.join('\n');
    expect(given, '已保存的全局指令进入新会话').toContain(globalText.trim());
    expect(given, '新会话仍有原项目指令').toContain(local.trim());
    expect(given, '放弃的草稿从未成为全局指令').not.toContain(draft.trim());
    await workspace.expectFile('AGENTS.md', local);
  },
);
