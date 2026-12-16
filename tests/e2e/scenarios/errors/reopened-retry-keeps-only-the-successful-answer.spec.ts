import { held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'restores only the successful retry in the transcript and in the next model request',
  {
    except: { acp: 'ACP streams both attempts to the editor without a reset for text already delivered.' },
  },
  async ({ product, model }) => {
    const question = 'Which cargo ship is scheduled?';
    const draft = 'The preliminary choice is Juniper.';
    const final = 'The confirmed ship is Albatross.';
    const followUp = 'When will it sail?';
    model.script(held('draft', say([draft, ' More details follow.']), 1), say(final), say('On Friday.'));

    await product.send(question);
    await model.hold('draft').reached();
    await product.expectReply(draft);
    model.hold('draft').cut();
    await product.waitIdle();
    await product.expectReply(final);
    await product.expectAbsent('Juniper');

    await product.restart();
    await product.expectTranscript(question);
    await product.expectReply(final);
    await product.expectAbsent('Juniper');
    expect(model.requests('main').map(request => request.state), '断流只重试一次，恢复时不重发').toEqual(['cut', 'finished']);

    await product.send(followUp);
    await product.waitIdle();
    await product.expectReply('On Friday.');
    const requests = model.requests('main');
    expect(requests, '重开后的追问只发出一次').toHaveLength(3);
    const prompts = requests[2]?.texts('user').filter(text => text.includes(question) || text.includes(followUp));
    expect(prompts, '原问题与追问各保留一份').toEqual([question, followUp]);
    expect(requests[2]?.userTextsSinceReply, '成功答复之后只有本次追问').toEqual([followUp]);
    expect(requests[2]?.texts('assistant'), '模型的历史里只有重试成功的答复，没有失败草稿').toEqual([final]);
  },
);
