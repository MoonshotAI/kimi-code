import { held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'sends a queued message as the user edited it after taking it back, once, and in its place in the queue',
  { except: { desktop: 'The up key takes a queued message back only in the terminal UI.', web: 'The up key takes a queued message back only in the terminal UI.', acp: 'ACP has no way to queue a message for the next turn while one runs.' } },
  async ({ product, model }) => {
    const prompt = 'Draft the release notes.';
    const first = 'List the breaking changes.';
    const second = 'Translate them';
    const addition = ' into French.';
    model.script(held('drafting', say(['Here are the ', 'release notes.']), 1), say('Two breaking changes.'), say('Voici les notes.'));

    await product.send(prompt);
    await model.hold('drafting').reached();
    await product.queue(first);
    await product.queue(second);
    await product.editQueued(second, addition);
    expect(model.requests('main'), '取回和重新排队都没有提前发给模型').toHaveLength(1);
    model.hold('drafting').release();
    await product.waitIdle();

    expect(model.requests('main').map((request) => request.userTextsSinceReply), '改过的消息按新内容只发一次，前一条不受影响').toEqual([[prompt], [first], [`${second}${addition}`]]);
    await product.expectTranscript(`${second}${addition}`);
    await product.expectReply('Voici les notes.');
  },
);
