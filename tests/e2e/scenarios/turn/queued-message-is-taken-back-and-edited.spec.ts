import { held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario, solidPng } from '../../support/scenario';

scenario(
  'sends a queued message as the user edited it after taking it back, once, and in its place in the queue',
  { except: { acp: 'ACP has no way to queue a message for the next turn while one runs.' } },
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

scenario(
  'keeps the image of a queued message that the user takes back, adds to and queues again',
  {
    workspace: { 'screenshot.png': solidPng(40, 30, [200, 30, 30, 255]) },
    provider: { capabilities: ['image_in'] },
    except: {
      tui: 'The terminal UI shows an image as a label in the message text, and its own tests cover taking that label back from the queue.',
      acp: 'ACP has no way to queue a message for the next turn while one runs.',
    },
  },
  async ({ product, model }) => {
    const prompt = 'Draft the page.';
    model.script(held('drafting', say(['Drafting the ', 'page now.']), 1), say('It matches the screenshot.'));

    await product.send(prompt);
    await model.hold('drafting').reached();
    await product.queueImage('screenshot.png', 'Match this');
    await product.editQueued('Match this', ' screenshot, please.');
    model.hold('drafting').release();
    await product.waitIdle();
    await product.expectReply('It matches the screenshot.');

    const requests = model.requests('main');
    expect(requests, '改过的消息只发一次').toHaveLength(2);
    expect(requests[1]?.userTextsSinceReply.join('\n'), '模型收到改过的文字').toContain('Match this screenshot, please.');
    const images = requests[1]?.view.messages.filter((message) => message.role === 'user').flatMap((message) => message.parts.filter((part) => part.type === 'image'));
    expect(images, '取回再排队，图片还在，只有一张').toHaveLength(1);
  },
);
