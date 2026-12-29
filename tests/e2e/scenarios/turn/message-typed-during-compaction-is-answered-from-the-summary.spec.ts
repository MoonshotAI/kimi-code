import { held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'holds a message typed while the context is being compacted, then answers it once from the summary, also after a restart',
  { except: { acp: 'An ACP editor sends /compact as a prompt and waits for it to end before it sends the next one.' } },
  async ({ product, model }) => {
    const first = 'Plan the ferry trip.';
    const firstReply = 'Take the harbor ferry at nine.';
    const summary = 'The user plans a ferry trip and leaves at nine.';
    const typed = 'What should I pack?';
    const typedReply = 'Pack a raincoat.';
    const last = 'Anything else?';
    model.script(say(firstReply), say(typedReply), say('Bring a snack.'));
    model.lane('compaction').script(held('summing up', say(summary)));

    await product.send(first);
    await product.waitIdle();
    await product.expectReply(firstReply);
    await product.startCompaction();
    await model.hold('summing up').reached();
    await product.queue(typed);
    expect(model.requests('main'), '压缩没结束，排着的消息还没有发给模型').toHaveLength(1);

    model.hold('summing up').release();
    await product.waitIdle();
    await product.expectReply(typedReply);
    await product.expectTranscript(typed);
    const answered = model.requests('main');
    expect(model.requests('compaction'), '只压缩了一次').toHaveLength(1);
    expect(answered, '压缩结束后，排着的消息只发一次').toHaveLength(2);
    expect(answered[1]?.userTextsSinceReply.at(-1), '排着的消息原样交给模型').toBe(typed);
    expect(answered[1]?.texts('user').some((text) => text.includes(summary)), '模型从摘要接着回答').toBe(true);
    expect(answered[1]?.texts('assistant').some((text) => text.includes(firstReply)), '压缩前的回答不再发给模型').toBe(false);

    await product.restart();
    await product.expectReply(typedReply);
    await product.send(last);
    await product.waitIdle();
    await product.expectReply('Bring a snack.');
    const continued = model.requests('main').at(-1);
    expect(continued?.texts('user').filter((text) => text === typed), '重启后，压缩时打的那条只有一份').toHaveLength(1);
    expect(continued?.texts('assistant').at(-1), '重启后，模型记得对那条消息的回答').toBe(typedReply);
  },
);
