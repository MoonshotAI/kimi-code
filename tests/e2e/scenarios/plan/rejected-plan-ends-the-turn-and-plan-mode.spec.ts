import { exitPlanMode, say, write, writePlan } from '@moonshot-ai/testkit/model';

import { approveRepositoryEdit, expect, scenario } from '../../support/scenario';

const PLAN = '# Cleanup plan\n\n- Delete the history folder\n';
const PLAN_ON = 'Plan mode is active';

scenario(
  'ends the turn when the user rejects a plan and leaves plan mode, so the next message is handled normally',
  {
    workspace: { 'history/notes.txt': 'keep me\n' },
    except: { tui: "Product gap: the terminal UI's plan review offers Approve, Reject and Revise; its Reject keeps plan mode on, and it has no Reject and Exit." },
  },
  async ({ product, model, workspace }) => {
    model.script(writePlan(PLAN), exitPlanMode(), write({ path: 'greeting.txt', content: 'hello\n' }), say('Added greeting.txt instead.'));

    await product.setPlanMode('on');
    await product.send('Plan a cleanup.');
    await product.expectPlanReview('Delete the history folder');
    await product.rejectPlanAndExit();
    await product.waitIdle();
    expect(model.requests('main'), '拒绝并退出计划后不再请求模型续跑').toHaveLength(2);

    await product.send('Just add greeting.txt instead.');
    await approveRepositoryEdit(product, { name: 'Write', target: 'greeting.txt' });
    await product.waitIdle();
    await product.expectReply('Added greeting.txt instead.');
    await workspace.expectFile('greeting.txt', 'hello\n');
    await product.setPlanMode('on');

    const requests = model.requests('main');
    expect(requests, '退出计划后新消息与写入结果各请求一次').toHaveLength(4);
    expect(requests[2]?.texts('tool').at(-1), '模型获知计划已被拒绝且计划模式已关闭').toContain('Plan rejected by user. Plan mode deactivated.');
    expect(requests[2]?.remindersSinceReply.join('\n'), '退出计划后新请求不再提醒处于计划模式').not.toContain(PLAN_ON);
  },
);
