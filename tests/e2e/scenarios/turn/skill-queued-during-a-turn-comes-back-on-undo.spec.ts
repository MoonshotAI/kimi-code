import { held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const QUOTE = '---\nname: quote\ndescription: Quote a price.\n---\n\nFirst [$0], second [$1], everything [$ARGUMENTS].\n';
const ARGS = '"budget $5" USD';
const SHOWN = `quote ${ARGS}`;
const BODY = 'First [budget $5], second [USD], everything ["budget $5" USD].';

scenario(
  'puts a skill that ran from the queue back into the message input on undo, and runs it again with the same arguments',
  {
    workspace: { '.kimi-code/skills/quote/SKILL.md': QUOTE },
    onlyOn: ['desktop', 'web'],
    reason: 'Only the window clients show a picked skill as a label in the message; the terminal UI and ACP send the typed command.',
  },
  async ({ product, model }) => {
    model.script(held('first', say(['Working on the ', 'first answer.']), 1), say('Quoted.'), say('Quoted again.'));
    await product.send('Start the first answer.');
    await model.hold('first').reached();
    await product.queueSkill('quote', ARGS);
    await product.expectQueued(SHOWN);
    model.hold('first').release();
    await product.waitIdle();
    await product.expectReply('Quoted.');
    await product.expectTranscript(SHOWN);

    await product.undo();
    await product.expectComposer(SHOWN);
    model.expectCacheBreak('undo rewrites the history', { at: 'history' });
    await product.submit(SHOWN);
    await product.waitIdle();
    await product.expectReply('Quoted again.');
    const requests = model.requests('main');
    expect(requests, '排队的一次、撤销后重发的一次，各请求模型一次').toHaveLength(3);
    expect(requests[2]?.userTextsSinceReply.join('\n'), '撤销后重发，模型收到的技能正文和参数不变').toContain(BODY);
    expect(requests[2]?.texts('user').filter((text) => text.includes(BODY)), '撤销掉的那次不再发给模型').toHaveLength(1);
  },
);
