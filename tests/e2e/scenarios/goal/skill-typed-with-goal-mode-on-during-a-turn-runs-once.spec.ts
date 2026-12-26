import { held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const QUOTE = '---\nname: quote\ndescription: Quote a price.\n---\n\nFirst [$0], second [$1], everything [$ARGUMENTS].\n';
const BODY = 'First [budget $5], second [USD], everything ["budget $5" USD].';

scenario(
  'runs a typed skill command once, without starting a goal, when the user picked goal mode while a turn was running',
  {
    workspace: { '.kimi-code/skills/quote/SKILL.md': QUOTE },
    onlyOn: ['desktop', 'web'],
    reason: 'Only the window clients have a goal mode to pick before typing; the terminal UI starts a goal with /goal.',
  },
  async ({ product, model }) => {
    model.script(held('first', say(['Working on the ', 'first answer.']), 1), say('Quoted.'));
    await product.send('Start the first answer.');
    await model.hold('first').reached();
    await product.sendSkillWithGoalArmed('quote', '"budget $5" USD');
    model.hold('first').release();
    await product.waitIdle();
    await product.expectReply('Quoted.');
    await product.expectGoal('none');
    const requests = model.requests('main');
    expect(requests, '技能只跑一次，没有目标让模型自己接着跑').toHaveLength(2);
    expect(requests[1]?.userTextsSinceReply.join('\n'), '技能正文按用户打的参数填好').toContain(BODY);
  },
);
