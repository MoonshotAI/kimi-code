import { call, createGoal, say, updateGoal } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'the editor receives the final goal summary live and sees it once after reopening the session',
  { onlyOn: ['acp'], reason: 'An ACP editor receives the summary after the original session/prompt has ended.' },
  async ({ product, model }) => {
    const objective = 'Check the travel budget';
    const progress = 'I checked the train fares.';
    const summary = 'The trip is 40 dollars under budget.';
    model.script(createGoal(objective), say(progress), updateGoal('complete'), say(summary));

    await product.send('Set a goal to check the travel budget and report the balance.');
    await product.approve();
    await product.waitIdle();
    await product.waitForUsageUpdates(3);
    await product.expectTranscript(progress);
    await product.expectTranscript(summary);
    const requests = model.requests('main');
    expect(requests, '创建目标、报告进度、完成目标、总结各一次').toHaveLength(4);
    expect(JSON.parse(requests[1]!.texts('tool')[0]!), '编辑器批准后创建指定目标').toMatchObject({ goal: { objective, status: 'active' } });
    expect(requests[3]!.texts('tool').filter(text => text.startsWith('Goal completed successfully.')), '总结请求收到一次完成结果').toHaveLength(1);

    await product.restart();
    await product.expectTranscript(summary);
    model.script(call('GetGoal', {}), say('No active goal.'));
    await product.send('Is the goal still active?');
    await product.waitIdle();
    await product.expectReply('No active goal.');
    const after = model.requests('main');
    expect(after, '重开后只有查询和回答').toHaveLength(6);
    expect(after[4]!.texts('assistant').filter(text => text === summary), '追问上下文中只有一份总结').toHaveLength(1);
    expect(JSON.parse(after[5]!.texts('tool').at(-1)!), '完成的目标没有恢复运行').toEqual({ goal: null });
  },
);
