import { held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'runs messages queued during a turn one after another once it ends',
  { except: { acp: 'ACP has no way to send a message while a turn runs: the editor waits for the session/prompt answer before it sends the next one.' } },
  async ({ product, model }) => {
    const prompt = 'Draft the release notes.';
    const first = 'Also list the breaking changes.';
    const second = 'Finally thank the contributors.';
    const answers = ['Here are the release notes.', 'Two breaking changes are listed.', 'The contributors are thanked.'] as const;
    model.script(held('drafting', say(['Here are the ', 'release notes.']), 1), say(answers[1]), say(answers[2]));

    await product.send(prompt);
    await model.hold('drafting').reached();
    await product.queue(first);
    await product.queue(second);
    expect(model.requests('main'), '当前回复未结束时，排队消息还没有发给模型').toHaveLength(1);
    model.hold('drafting').release();
    await product.waitIdle();

    const requests = model.requests('main');
    expect(requests.map((request) => request.state), '原消息和两条排队消息各发一次且正常完成').toEqual(['finished', 'finished', 'finished']);
    expect(requests.map((request) => request.userTextsSinceReply), '两条排队消息依次各作为新回合交给模型').toEqual([[prompt], [first], [second]]);
    await product.expectReply(answers[2]);
    for (const text of [prompt, first, second, ...answers]) await product.expectTranscript(text);
  },
);
