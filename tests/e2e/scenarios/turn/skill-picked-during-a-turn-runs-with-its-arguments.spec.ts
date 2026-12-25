import { held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const QUOTE = '---\nname: quote\ndescription: Quote a price.\n---\n\nFirst [$0], second [$1], everything [$ARGUMENTS].\n';
const ARGS = '"budget $5" USD';
const BODY = 'First [budget $5], second [USD], everything ["budget $5" USD].';

scenario(
  'runs a skill the user queued during a turn, with the arguments typed after it filled into the skill body',
  {
    workspace: { '.kimi-code/skills/quote/SKILL.md': QUOTE },
    except: { acp: 'An ACP editor waits for the turn to end before it sends the next prompt, so it has no queue.' },
  },
  async ({ product, model }) => {
    model.script(held('first', say(['Working on the ', 'first answer.']), 1), say('Quoted.'));
    await product.send('Start the first answer.');
    await model.hold('first').reached();
    await product.queueSkill('quote', ARGS);
    expect(model.requests('main'), '回合没结束，排着的技能还没有发给模型').toHaveLength(1);

    model.hold('first').release();
    await product.waitIdle();
    await product.expectReply('Quoted.');
    const requests = model.requests('main');
    expect(requests, '排着的技能只发一次').toHaveLength(2);
    expect(requests[1]?.userTextsSinceReply.join('\n'), '模型收到技能正文，参数按用户打的填入').toContain(BODY);
  },
);
