import { read, say, withoutReminders, type ModelRequest } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

function results(request: ModelRequest) {
  return request.view.messages.filter(message => message.role === 'tool').map(({ callId, text }) => ({ callId, text }));
}

scenario(
  'reopens both sides of a fork with the shared file result and only the file read on that side',
  { workspace: { 'trip.txt': 'Route V17\n', 'hotel.txt': 'Room M42\n', 'train.txt': 'Seat P29\n' } },
  async ({ product, model }) => {
    const trip = 'Read trip.txt.';
    const hotel = 'Read hotel.txt.';
    const train = 'Read train.txt.';
    const followUp = 'Which references did we find?';
    model.script(
      read('trip.txt'), say('I found the route.'),
      read('hotel.txt'), say('I found the room.'),
      read('train.txt'), say('I found the seat.'),
      say('Route and seat confirmed.'), say('Route and room confirmed.'),
    );

    await product.send(trip);
    await product.waitIdle();
    await product.expectReply('I found the route.');
    await product.fork();
    await product.expectTranscript('I found the route.');
    await product.send(hotel);
    await product.waitIdle();
    await product.expectReply('I found the room.');
    await product.openSession(trip);
    await product.send(train);
    await product.waitIdle();
    await product.expectReply('I found the seat.');

    const shared = { callId: model.callId(0, 0), text: expect.stringContaining('Route V17') };
    const room = { callId: model.callId(2, 0), text: expect.stringContaining('Room M42') };
    const seat = { callId: model.callId(4, 0), text: expect.stringContaining('Seat P29') };
    const forkHistory = results(model.request(3));
    const sourceHistory = results(model.request(5));
    expect(forkHistory, '分叉会话读到共同路线和自己的房间号').toEqual([shared, room]);
    expect(sourceHistory, '原会话读到共同路线和自己的座位号').toEqual([shared, seat]);

    await product.restart();
    for (const branch of [
      { prompt: train, file: 'train.txt', own: 'I found the seat.', other: 'I found the room.', answer: 'Route and seat confirmed.', before: sourceHistory },
      { prompt: hotel, file: 'hotel.txt', own: 'I found the room.', other: 'I found the seat.', answer: 'Route and room confirmed.', before: forkHistory },
    ]) {
      if (branch.prompt === hotel) await product.openSession(`Fork: ${trip}`);
      await product.expectReply(branch.own);
      await product.expectAbsent(branch.other);
      await product.expectTool({ name: 'Read', target: branch.file, status: 'done' });
      await product.send(followUp);
      await product.waitIdle();
      await product.expectReply(branch.answer);
      const request = model.requests('main').at(-1)!;
      expect(results(request), '追问保留本分支原来的调用标识和结果，顺序与内容均不变').toEqual(branch.before);
      expect(request.texts('user').map(withoutReminders).filter(Boolean), '原问题、本分支的读取和追问各保留一次').toEqual([trip, branch.prompt, followUp]);
      expect(request.texts('assistant').filter(Boolean), '只带入共同答复和本分支的答复').toEqual(['I found the route.', branch.own]);
      expect(request.userTextsSinceReply, '只发送当前追问一次').toEqual([followUp]);
    }
    expect(model.requests('main'), '三次读取和两次追问，重开和切换时不重发请求').toHaveLength(8);
  },
);
