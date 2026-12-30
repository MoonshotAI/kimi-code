import { kimiModelOptions, say, type FakeModel, type ModelRequest } from '@moonshot-ai/testkit/model';

import { expect, mp4Video, scenario, solidPng } from '../../support/scenario';

const MESSAGES = ['login', 'search', 'checkout'].map((page, index) => ({
  text: `Here is how the ${page} page behaves.`,
  answer: `The ${page} page looks fine.`,
  video: `${page}.mp4`,
  pictures: Array.from({ length: 4 }, (_, picture) => ({ name: `${page}-${picture + 1}.png`, colour: [60 * index + 40, 50 * picture + 40, 120, 255] as const })),
}));
const videos = MESSAGES.map(({ video }) => video);
const pictures = MESSAGES.flatMap((message) => message.pictures.map(({ name }) => name));

function filesIn(model: FakeModel, request: ModelRequest | undefined, type: 'image' | 'video'): readonly (string | undefined)[] {
  const urls = (request?.view.messages ?? []).flatMap((message) => message.parts.flatMap((part) => (part.type === type ? [part.url] : [])));
  return urls.map((url) => model.uploads().find((upload) => url === `ms://${upload.id}`)?.filename);
}

scenario(
  'goes on after several messages with recordings and screenshots, a compaction and a restart, and says when the oldest recording no longer fits',
  {
    onlyOn: ['desktop', 'web'],
    reason: 'Only Desktop and Web let the user put several files into one message.',
    provider: kimiModelOptions('k3.1-pro'),
    workspace: Object.fromEntries(
      MESSAGES.flatMap((message) => [[message.video, mp4Video(200)] as const, ...message.pictures.map(({ name, colour }) => [name, solidPng(1440, 900, colour)] as const)]),
    ),
  },
  async ({ product, model }) => {
    model.script(...MESSAGES.map(({ answer }) => say(answer)), say('The checkout page needs a clearer total.'), say('The login page came first.'));
    model.lane('compaction').script(say('The login, search and checkout pages were reviewed.'));

    for (const [index, message] of MESSAGES.entries()) {
      for (const file of [message.video, ...message.pictures.map(({ name }) => name)]) await product.addAttachment(file);
      const tooLong = index === MESSAGES.length - 1;
      if (tooLong) model.expectCacheBreak('the oldest recording makes room for the newest one', { at: 'history' });
      await product.send(message.text);
      if (tooLong) await product.expectNotice('Conversation videos exceeded the 500s per-request total duration limit; 1 video(s) were omitted');
      await product.waitIdle();
      await product.expectReply(message.answer);
    }
    await product.compact();
    await product.send('What should change?');
    await product.waitIdle();
    await product.expectReply('The checkout page needs a clearer total.');
    await product.restart();
    await product.send('Which page came first?');
    await product.waitIdle();
    await product.expectReply('The login page came first.');

    const requests = model.requests('main');
    expect(requests.map(({ state }) => state), '每个请求都被模型服务接受').toEqual(Array.from({ length: 5 }, () => 'finished'));
    expect(requests.map((request) => filesIn(model, request, 'video')), '超过 500 秒后只少了最早的那段录屏，压缩和重启后也一样').toEqual([
      [videos[0]],
      [videos[0], videos[1]],
      ...Array.from({ length: 3 }, () => [videos[1], videos[2]]),
    ]);
    expect(requests.map((request) => filesIn(model, request, 'image')), '截图按发送的顺序一张不少').toEqual([pictures.slice(0, 4), pictures.slice(0, 8), pictures, pictures, pictures]);
    expect(model.uploads().map(({ filename }) => filename), '每个文件只上传一次，重启后不重新上传').toEqual(MESSAGES.flatMap((message) => [message.video, ...message.pictures.map(({ name }) => name)]));
  },
);
