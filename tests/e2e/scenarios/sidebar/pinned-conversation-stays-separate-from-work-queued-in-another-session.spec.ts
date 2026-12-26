import { held, say, withoutReminders } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'keeps the pinned conversation separate when another session finishes queued work in the background and the user restarts',
  {
    onlyOn: ['desktop', 'web'],
    reason: 'Only Web and Desktop have a Pinned section and let the user switch sessions while a reply is streaming.',
  },
  async ({ product, model }) => {
    const pinned = 'Plan a harbor walk.';
    const plan = 'Start at the pier.';
    const other = 'Review the release.';
    const queued = 'Include the test results.';
    const review = 'The review is complete.';
    const results = 'The smoke tests passed.';
    const followUp = 'Where should we meet?';
    const last = 'Can we publish?';
    model.script(
      say(plan),
      held('review', say(review)),
      held('results', say(results)),
      say('Meet at the pier.'),
      say('Ready to publish.'),
    );

    await product.send(pinned);
    await product.waitIdle();
    await product.expectReply(plan);
    await product.pinSession();
    await product.newSession();
    await product.send(other);
    await model.hold('review').reached();
    await product.queue(queued);
    await product.openSession(pinned);
    await product.expectReply(plan);
    await product.expectPinned();

    model.hold('review').release();
    const background = await model.hold('results').reached();
    await product.expectSessionBadge(other, 'working');
    expect(background.userTextsSinceReply, '后台会话只发送排队的那条消息').toEqual([queued]);
    expect(background.texts('assistant'), '排队消息接在后台会话的回复之后').toEqual([review]);
    model.hold('results').release();
    await product.expectSessionBadge(other, 'unread');
    await product.expectAbsent(results);
    await product.send(followUp);
    await product.waitIdle();
    await product.expectReply('Meet at the pier.');

    await product.restart();
    await product.expectPinned();
    await product.expectReply('Meet at the pier.');
    await product.expectAbsent(results);
    await product.openSession(other);
    await product.expectTranscript(queued);
    await product.expectReply(results);
    await product.expectAbsent('Meet at the pier.');
    await product.send(last);
    await product.waitIdle();
    await product.expectReply('Ready to publish.');

    const requests = model.requests('main');
    expect(requests, '切换和重启不重发，两边共五次主请求').toHaveLength(5);
    expect(requests[3]!.texts('user').map(withoutReminders).filter(Boolean), '置顶会话的追问没有混入后台消息').toEqual([pinned, followUp]);
    expect(requests[3]!.texts('assistant'), '置顶会话只带自己的回复').toEqual([plan]);
    expect(requests[4]!.texts('user').map(withoutReminders).filter(Boolean), '重开后原问题、排队消息和追问各出现一次').toEqual([other, queued, last]);
    expect(requests[4]!.texts('assistant'), '重开后的后台会话只包含自己两轮答复').toEqual([review, results]);
  },
);
