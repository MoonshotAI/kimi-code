import { held, httpError, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'runs messages queued during a turn one after another once it ends',
  { except: { acp: 'ACP has no way to queue a message for the next turn while one runs' } },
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

scenario(
  'still runs a queued message when the turn before it fails',
  { except: { acp: 'ACP has no way to queue a message for the next turn while one runs' } },
  async ({ product, model }) => {
    const prompt = 'Draft the release notes.';
    const queued = 'Also list the breaking changes.';
    const refusal = 'The example service refused this request.';
    model.script(held('drafting', httpError(400, { message: refusal })), say('Two breaking changes are listed.'));

    await product.send(prompt);
    await model.hold('drafting').reached();
    await product.queue(queued);
    model.hold('drafting').release();
    await expect.poll(() => model.requests('main').length, { message: '前一条失败后，排队的消息自己发出去，不用用户再按一次' }).toBe(2);
    await product.waitIdle();

    await product.expectReply('Two breaking changes are listed.');
    expect(model.requests('main').map((request) => request.userTextsSinceReply), '失败的消息和排队的消息按顺序都交给模型').toEqual([[prompt], [prompt, queued]]);
  },
);
