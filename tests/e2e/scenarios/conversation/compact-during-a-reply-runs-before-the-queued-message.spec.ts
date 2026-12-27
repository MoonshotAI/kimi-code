import { held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'finishes the reply the user asked to compact in the middle of, compacts, and only then answers the queued message from the summary, also after a restart',
  { except: { acp: 'ACP has no queue for the next turn, and /compact there is a prompt that waits until compaction finishes rather than returning as scheduled; packages/acp-server/test/compaction-notices.test.ts covers /compact sent while a turn runs.' } },
  async ({ product, model }) => {
    const first = 'Plan the ferry trip.';
    const firstReply = 'Take the harbor ferry at nine.';
    const instruction = 'Keep the departure time.';
    const summary = 'The user plans a ferry trip and leaves at nine.';
    const queued = 'What should I pack?';
    const queuedReply = 'Pack a raincoat.';
    model.script(held('planning', say(['Take the harbor ferry ', 'at nine.']), 1), say(queuedReply), say('Bring a snack.'));
    model.lane('compaction').script(held('summing up', say(summary)));

    await product.send(first);
    await model.hold('planning').reached();
    await product.queue(queued);
    await product.compactDuringTurn(instruction);
    expect(model.requests().map((request) => [request.lane, request.state]), '回答没结束，压缩和排着的消息都在等').toEqual([['main', 'held']]);

    model.hold('planning').release();
    await model.hold('summing up').reached();
    await product.expectTranscript(firstReply);
    expect(model.requests().map((request) => [request.lane, request.state]), '回答完整结束后先压缩，排着的消息继续等').toEqual([['main', 'finished'], ['compaction', 'held']]);
    const [asked] = model.requests('compaction');
    expect(asked?.texts('assistant'), '压缩的是完整的回答').toContain(firstReply);
    expect(asked?.texts('user').some((text) => text.includes(instruction)), '回答进行中附加的压缩要求交给写摘要的模型').toBe(true);

    model.hold('summing up').release();
    await product.waitIdle();
    await product.expectReply(queuedReply);
    await product.expectTranscript(firstReply);
    await product.expectTranscript(queued);
    expect(model.requests().map((request) => request.lane), '压缩一次，排着的消息只发一次').toEqual(['main', 'compaction', 'main']);
    const answered = model.requests('main')[1];
    expect(answered?.userTextsSinceReply.at(-1), '排着的消息原样交给模型').toBe(queued);
    expect(answered?.texts('user').some((text) => text.includes(summary)), '模型从摘要接着回答').toBe(true);
    expect(answered?.texts('assistant'), '压缩前的回答不再发给模型').not.toContain(firstReply);

    await product.restart();
    await product.expectReply(queuedReply);
    await product.send('Anything else?');
    await product.waitIdle();
    await product.expectReply('Bring a snack.');
    const continued = model.requests('main').at(-1);
    expect(continued?.texts('user').filter((text) => text === queued), '重启后，排队的那条只有一份').toHaveLength(1);
    expect(continued?.texts('assistant'), '重启后，模型只记得摘要之后的回答').toEqual([queuedReply]);
  },
);
