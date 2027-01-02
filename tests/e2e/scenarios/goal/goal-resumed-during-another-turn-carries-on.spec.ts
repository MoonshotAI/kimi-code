import { held, say, updateGoal } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const CONTINUE = /^Continue working toward the active goal\./;

scenario(
  'resumes a paused goal while the agent answers another message, lets that answer finish, and then goes on with the goal',
  { except: { desktop: 'Resuming during a turn is a slash command here; the desktop driver resumes only between turns.', web: 'Resuming during a turn is a slash command here; the page driver resumes only between turns.', acp: 'kimi acp does not publish /goal among its commands, and ACP has no request that starts, pauses, resumes or cancels a goal.' } },
  async ({ product, model }) => {
    const question = 'What time is the release?';
    model.script(
      say('Drafted the changelog.'),
      held('polishing', say('Polished the wording.')),
      held('answering', say(['The release is ', 'at noon.']), 1),
      updateGoal('complete'),
      say('The changelog is complete.'),
    );

    await product.startGoal('Write the changelog for the release');
    await model.hold('polishing').reached();
    await product.controlGoal('pause');
    model.hold('polishing').release();
    await product.waitIdle();

    await product.send(question);
    await model.hold('answering').reached();
    await product.controlGoal('resume');
    await product.expectGoal('active');
    model.hold('answering').release();
    await product.waitIdle();

    await product.expectTranscript('The release is at noon.');
    await product.expectReply('The changelog is complete.');
    await product.expectGoal('none');
    const requests = model.requests('main');
    expect(requests.map((request) => request.state), '恢复目标没有打断正在回答的问题').toEqual(['finished', 'aborted', 'finished', 'finished', 'finished']);
    expect(requests[2]?.userTextsSinceReply.at(-1), '问题原样发给模型').toBe(question);
    expect(requests[3]?.userTextsSinceReply.at(-1), '回答结束后目标自动续跑').toMatch(CONTINUE);
  },
);
