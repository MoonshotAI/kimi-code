import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'keeps an unsent prompt in the session it was written in, across a switch to another session and a restart',
  { onlyOn: ['desktop', 'web'], reason: 'Only the windows keep a draft per session; the terminal UI has one input, and an ACP editor keeps its own.' },
  async ({ product, model }) => {
    const trip = 'Plan the trip.';
    const draft = 'Book the hotel.';
    const recipe = 'Write the recipe.';
    model.script(say('The plan is ready.'), say('The hotel is booked.'), say('The recipe is written.'), say('A smaller hotel is booked.'));

    await product.send(trip);
    await product.waitIdle();
    await product.send(draft);
    await product.waitIdle();
    await product.undo();
    await product.expectComposer(draft);

    await product.newSession();
    await product.expectComposer('');
    await product.send(recipe);
    await product.waitIdle();
    await product.expectReply('The recipe is written.');
    await product.openSession(trip);
    await product.expectComposer(draft);
    await product.restart({ resumes: [{ from: 'user', text: recipe }, { from: 'model', text: 'The recipe is written.' }] });
    await product.expectComposer('');
    await product.openSession(trip, [{ prompt: trip, reply: 'The plan is ready.' }]);
    await product.expectComposer(draft);
    expect(model.requests('main'), '切换会话和重启都没有把草稿发出去').toHaveLength(3);

    await product.submit(draft);
    await product.waitIdle();
    await product.expectReply('A smaller hotel is booked.');
    const sent = model.requests('main')[3];
    expect(sent?.userTextsSinceReply, '草稿原样发到写它的会话').toEqual([draft]);
    expect(sent?.texts('assistant'), '收到草稿的会话只有自己的历史').toEqual(['The plan is ready.']);
  },
);
