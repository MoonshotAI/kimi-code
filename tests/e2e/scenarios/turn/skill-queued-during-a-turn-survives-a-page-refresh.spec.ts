import { held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const QUOTE = '---\nname: quote\ndescription: Quote a price.\n---\n\nFirst [$0], second [$1], everything [$ARGUMENTS].\n';
const ARGS = '"budget $5" USD';
const SHOWN = `quote ${ARGS}`;
const BODY = 'First [budget $5], second [USD], everything ["budget $5" USD].';

scenario(
  'keeps a skill queued during a turn through a page refresh, then runs it with its arguments',
  {
    workspace: { '.kimi-code/skills/quote/SKILL.md': QUOTE },
    onlyOn: ['web'],
    reason: 'Only Web can reload the page while the same server keeps generating the response.',
  },
  async ({ product, model }) => {
    const prompt = 'Plan the migration.';
    model.script(held('plan', say(['Drafting the plan.', ' The first draft is done.']), 1), say('Quoted.'));
    await product.send(prompt);
    await model.hold('plan').reached();
    await product.expectReply('Drafting the plan.');
    await product.queueSkill('quote', ARGS);
    await product.reloadPage();
    await product.expectTranscript(prompt);
    await product.expectQueued(SHOWN);
    expect(model.requests('main'), '刷新时排着的技能还没有发给模型').toHaveLength(1);

    model.hold('plan').release();
    await product.waitIdle();
    await product.expectReply('Quoted.');
    await product.expectTranscript(SHOWN);
    const requests = model.requests('main');
    expect(requests, '刷新后排着的技能只发一次').toHaveLength(2);
    expect(requests[1]?.userTextsSinceReply.join('\n'), '刷新后模型收到技能正文，参数按用户打的填入').toContain(BODY);
  },
);
