import { say, updateGoal } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const GOAL = 'Write the release notes';

scenario(
  'withdraws a goal the agent just completed from the screen and from what the model remembers',
  { except: { acp: 'ACP has no request to withdraw a message, and kimi acp does not publish /goal.' } },
  async ({ product, model }) => {
    model.script(say('The Loire.'), say('Wrote the first half.'), updateGoal('complete'), say('The notes are done.'), say('Started over.'));
    await product.send('Name a river.');
    await product.waitIdle();
    await product.startGoal(GOAL);
    await product.expectReply('The notes are done.');
    await product.waitIdle();

    await product.undo(GOAL);
    await product.expectComposer(GOAL);
    await product.expectReply('The Loire.');
    await product.expectTranscript('Wrote the first half.', 0);
    model.expectCacheBreak('undo rewrites the history', { at: 'history' });
    await product.submit(GOAL);
    await product.waitIdle();
    await product.expectReply('Started over.');

    const after = model.requests('main').at(-1);
    expect(after?.texts('assistant'), '撤回目标后，模型不再记得目标期间写的内容').toEqual(['The Loire.']);
    expect(after?.texts('user').filter((text) => text === GOAL), '重新提交后，模型只收到一次这句话').toHaveLength(1);
  },
);
