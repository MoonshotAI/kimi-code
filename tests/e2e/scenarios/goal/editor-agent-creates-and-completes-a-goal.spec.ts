import { call, say, updateGoal } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'an editor user sees an agent finish a goal without a goal slash command',
  {
    onlyOn: ['acp'],
    reason: 'ACP users rely on model tools to control goals because kimi acp offers no /goal command.',
  },
  async ({ product, model }) => {
    const objective = 'Review the travel budget';
    const summary = 'Budget balanced.';
    model.script(
      call('CreateGoal', { objective }),
      updateGoal('complete'),
      say(summary),
      call('GetGoal', {}),
      say('No active objective.'),
    );
    await product.send('Set and complete a goal for this review.');
    await product.approve();
    await product.waitIdle();
    await product.waitForUsageUpdates(2);
    await product.expectTranscript(summary);
    const requests = model.requests('main');
    expect(requests, '主模型只创建一次、完成一次、总结一次').toHaveLength(3);
    expect(JSON.parse(requests[1]!.texts('tool')[0]!), '经编辑器批准后创建了指定目标').toMatchObject({ goal: { objective, status: 'active' } });
    expect(requests[2]!.texts('tool').filter(result => result.startsWith('Goal completed successfully.')), '自动总结只接收一次目标完成结果').toHaveLength(1);
    await product.restart();
    await product.expectTranscript(summary);
    await product.send('Are we done?');
    await product.waitIdle();
    await product.expectReply('No active objective.');
    const after = model.requests('main');
    expect(after, '重开后只发生查询和回答，不再自动续跑').toHaveLength(5);
    expect(after[3]?.texts('assistant').filter(text => text === summary), '重开的模型上下文中总结只出现一次').toHaveLength(1);
    expect(JSON.parse(after[4]!.texts('tool').at(-1)!), '重开后模型查到没有活动目标').toEqual({ goal: null });
  },
);
