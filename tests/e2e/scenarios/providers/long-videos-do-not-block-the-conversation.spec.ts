import { call, say, type ModelRequest } from '@moonshot-ai/testkit/model';

import { expect, KIMI, mp4Video, scenario } from '../../support/scenario';

function videos(request: ModelRequest): number {
  return request.view.messages.flatMap((message) => message.parts).filter((part) => part.type === 'video').length;
}

scenario(
  'goes on with the conversation, also after a restart, once the videos in it are longer together than Kimi accepts',
  { provider: KIMI.provider, workspace: { 'morning.mp4': mp4Video(300), 'evening.mp4': mp4Video(300) } },
  async ({ product, model }) => {
    model.script(
      KIMI.calls('morning', call('ReadMediaFile', { path: 'morning.mp4' })),
      say('The morning is quiet.'),
      KIMI.calls('evening', call('ReadMediaFile', { path: 'evening.mp4' })),
      say('The evening is busy.'),
      say('The evening.'),
    );

    await product.send('Watch morning.mp4.');
    await product.waitIdle();
    await product.expectReply('The morning is quiet.');
    model.expectCacheBreak('the older video makes room for the newer one', { at: 'history', keepsBefore: 'Watch morning.mp4.' });
    await product.send('Now watch evening.mp4.');
    await product.waitIdle();
    await product.expectReply('The evening is busy.');
    await product.restart();
    await product.send('Which one was busier?');
    await product.waitIdle();
    await product.expectReply('The evening.');

    const requests = model.requests('main');
    expect(requests.map((request) => request.state), '每个请求都被模型服务接受').toEqual(Array.from({ length: 5 }, () => 'finished'));
    expect(requests.map(videos), '第二段视频读进来后，只留放得下的那一段').toEqual([0, 1, 1, 1, 1]);
    const last = requests[4]!.view.messages;
    expect(last.findIndex((message) => message.parts.some((part) => part.type === 'video')), '留下的是新的那一段').toBeGreaterThan(last.findIndex((message) => message.text.includes('Now watch evening.mp4.')));
  },
);
