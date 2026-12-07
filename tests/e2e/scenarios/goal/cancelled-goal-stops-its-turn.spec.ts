import { held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const OBJECTIVE = 'Tag the release in git';
const GOAL_REMINDER = 'You are working under an active goal (goal mode).';
const CANCELLED_REMINDER = 'The user cancelled the current goal.';

scenario(
  'stops the running turn when the user cancels the goal, runs no further turn, and tells the model about the cancellation after a restart',
  { except: { acp: 'kimi acp does not publish /goal among its commands, and ACP has no request that starts, pauses, resumes or cancels a goal.' } },
  async ({ product, model }) => {
    const remindersAt = (index: number, prefix: string) =>
      model.requests('main')[index]?.remindersSinceReply.filter((reminder) => reminder.startsWith(prefix));
    model.script(say('Preparing the tag.'), held('tagging', say('Tag pushed.')), say('No goal is running.'));

    await product.startGoal(OBJECTIVE);
    const tagging = model.hold('tagging');
    await tagging.reached();
    await product.controlGoal('cancel');
    await expect.poll(() => model.requests('main')[1]?.state).toBe('aborted');
    tagging.release();
    await product.waitIdle();
    await product.expectGoal('none');
    await product.expectAbsent('Tag pushed.');
    expect(model.requests('main')).toHaveLength(2);

    await product.restart();
    await product.expectGoal('none');
    await product.send('Is a goal running?');
    await product.waitIdle();
    await product.expectReply('No goal is running.');
    expect(model.requests('main')).toHaveLength(3);
    expect(remindersAt(2, CANCELLED_REMINDER)).toHaveLength(1);
    expect(remindersAt(2, GOAL_REMINDER)).toEqual(remindersAt(1, GOAL_REMINDER));
  },
);
