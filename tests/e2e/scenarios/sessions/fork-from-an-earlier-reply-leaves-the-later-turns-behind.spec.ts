import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'forks from an earlier reply: the fork has the conversation up to that reply, and the source keeps everything',
  { onlyOn: ['desktop', 'web'], reason: 'Only the windows have a fork button under each reply; the terminal UI and an ACP editor fork a session as a whole.' },
  async ({ product, model }) => {
    const trip = 'Plan the trip.';
    const hotel = 'Book the hotel.';
    model.script(say('The plan is ready.'), say('The hotel is booked.'), say('The tent is packed.'), say('Breakfast is included.'));

    await product.send(trip);
    await product.waitIdle();
    await product.send(hotel);
    await product.waitIdle();
    await product.expectReply('The hotel is booked.');

    await product.forkAfter('The plan is ready.');
    await product.expectSessions([trip, `Fork: ${trip}`]);
    await product.expectReply('The plan is ready.');
    await product.expectTranscript('The hotel is booked.', 0);
    await product.send('Go camping instead.');
    await product.waitIdle();
    await product.expectReply('The tent is packed.');

    await product.openSession(trip);
    await product.expectReply('The hotel is booked.');
    await product.send('Is breakfast included?');
    await product.waitIdle();
    await product.expectReply('Breakfast is included.');

    const [, , inFork, inSource] = model.requests('main');
    expect(inFork?.texts('assistant'), '分叉会话只带所选回复为止的回复').toEqual(['The plan is ready.']);
    expect(inFork?.texts('user'), '分叉会话保留所选回复之前的提示').toContain(trip);
    expect(inFork?.texts('user'), '分叉会话不带所选回复之后的提示').not.toContain(hotel);
    expect(inSource?.texts('assistant'), '原会话的历史完整，且不混入分叉会话').toEqual(['The plan is ready.', 'The hotel is booked.']);
  },
);
