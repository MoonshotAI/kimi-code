import { held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const QUOTE = '---\nname: quote\ndescription: Quote a price.\n---\n\nFirst [$0], second [$1], everything [$ARGUMENTS].\n';
const PROMPT = 'Start the first answer.';

scenario(
  'says why a command cannot be queued during a turn and leaves it in the message input',
  {
    workspace: { '.kimi-code/skills/quote/SKILL.md': QUOTE },
    onlyOn: ['desktop', 'web'],
    reason: 'Desktop and Web share the composer this guards; the terminal UI has its own input and its own rules for commands during a turn.',
  },
  async ({ product, model }) => {
    model.script(held('first', say(['Working on the ', 'first answer.']), 1));
    await product.send(PROMPT);
    await model.hold('first').reached();
    await product.queueRefused('/skill:quoet one two', '/skill:quoet is not an available skill, so nothing was sent');
    await product.expectComposer('/skill:quoet one two');
    expect(model.requests('main'), '打错名字的技能命令没有发给模型').toHaveLength(1);

    model.hold('first').release();
    await product.waitIdle();
    await product.expectReply('Working on the first answer.');
    expect(model.requests('main').map((request) => request.userTextsSinceReply), '回合结束后，留在输入框里的命令也没有自己发出去').toEqual([[PROMPT]]);
  },
);
