import { held, say, updateGoal } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const OBJECTIVE = 'Write the changelog for the release';
const GOAL_REMINDER = 'You are working under an active goal (goal mode).';
const CONTINUE = /^Continue working toward the active goal\./;
const BLOCKED = 'Blocked: the release date is unknown.';
const DONE = 'The changelog is complete.';

scenario(
  'keeps working on a goal turn after turn, stops the running continuation when paused, goes on after each resume until the agent completes it, and after a restart shows those turns with no goal',
  { except: { acp: 'kimi acp does not publish /goal among its commands, and ACP has no request that starts, pauses, resumes or cancels a goal.' } },
  async ({ product, model }) => {
    model.script(
      say('Drafted the changelog.'),
      held('polishing', say('Polished the wording.')),
      updateGoal('blocked'),
      say(BLOCKED),
      updateGoal('complete'),
      say(DONE),
      say('Nothing is left to do.'),
    );

    await product.startGoal(OBJECTIVE);
    const polishing = model.hold('polishing');
    await polishing.reached();
    await product.expectGoal('active');
    const [first, continuation] = model.requests('main');
    expect(first?.userTextsSinceReply, '开始目标时模型收到目标原文').toEqual([OBJECTIVE]);
    expect(first?.remindersSinceReply.filter((reminder) => reminder.startsWith(GOAL_REMINDER) && reminder.includes(OBJECTIVE)), '首轮请求带着一条包含目标原文的目标提醒').toHaveLength(1);
    expect(continuation?.userTextsSinceReply, '自动续跑只新增一条用户消息').toHaveLength(1);
    expect(continuation?.userTextsSinceReply[0], '自动续跑消息要求模型继续完成目标').toMatch(CONTINUE);

    await product.controlGoal('pause');
    await expect.poll(() => model.requests('main')[1]?.state, { message: '暂停目标时续跑请求被产品取消' }).toBe('aborted');
    polishing.release();
    await product.waitIdle();
    await product.expectGoal('paused');
    await product.expectAbsent('Polished the wording.');
    expect(model.requests('main'), '暂停后不再自动请求模型续跑').toHaveLength(2);

    await product.controlGoal('resume');
    await product.waitIdle();
    await product.expectReply(BLOCKED);
    await product.expectGoal('blocked');
    const blocked = model.requests('main');
    expect(blocked, '恢复后模型报告被卡住，未继续自动续跑').toHaveLength(4);
    expect(blocked[3]?.texts('tool').filter((text) => text.startsWith('Goal blocked.')), '模型收到一次目标已被卡住的工具结果').toHaveLength(1);

    await product.controlGoal('resume');
    await product.waitIdle();
    await product.expectReply(DONE);
    await product.expectGoal('none');
    const completed = model.requests('main');
    expect(completed, '再次恢复后模型完成目标，未继续自动续跑').toHaveLength(6);
    expect(completed[5]?.texts('tool').filter((text) => text.startsWith('Goal completed successfully.')), '模型收到一次目标已完成的工具结果').toHaveLength(1);

    await product.restart();
    await product.expectTranscript(BLOCKED);
    await product.expectTranscript(DONE);
    await product.expectGoal('none');
    await product.send('Is anything left?');
    await product.waitIdle();
    await product.expectReply('Nothing is left to do.');
    const after = model.requests('main');
    expect(after, '目标完成并重启后追问只请求模型一次').toHaveLength(7);
    expect(after[6]?.remindersSinceReply.filter((reminder) => reminder.startsWith(GOAL_REMINDER)), '目标完成并重启后不再加入目标提醒').toEqual([]);
  },
);
