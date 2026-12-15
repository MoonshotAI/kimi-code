import { say, type FakeModel, type ModelRequest } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const PICTURES = {
  'red.png': Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64'),
  'blue.png': Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC', 'base64'),
};

function picturesIn(model: FakeModel, request: ModelRequest | undefined): readonly string[] {
  const urls = (request?.view.messages ?? []).filter((message) => message.role === 'user').flatMap((message) => message.parts.flatMap((part) => (part.type === 'image' ? [part.url] : [])));
  return urls.map((url) => {
    if (url.startsWith('data:')) {
      const bytes = Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
      return Object.entries(PICTURES).find(([, picture]) => picture.equals(bytes))?.[0] ?? `another picture: ${url.slice(0, 40)}`;
    }
    const upload = model.uploads().find((item) => url === `ms://${item.id}`);
    return upload === undefined ? `nothing uploaded at ${url}` : upload.filename;
  });
}

scenario(
  'sends only the image the user keeps in the message input, and the history after a restart holds only that image',
  {
    onlyOn: ['desktop', 'web'],
    reason: 'Only Desktop and Web keep picked files in a list above the message input, where the user can take one away before sending.',
    workspace: { 'shots/red.png': PICTURES['red.png'], 'shots/blue.png': PICTURES['blue.png'] },
    provider: { capabilities: ['image_in'] },
  },
  async ({ product, model }) => {
    model.script(say('The picture is blue.'), say('It was blue.'));

    await product.addAttachment('shots/red.png');
    await product.addAttachment('shots/blue.png');
    await product.removeAttachment('shots/red.png');
    expect(model.requests('main'), '前提：增删附件尚未向模型发送消息').toHaveLength(0);
    await product.send('Which colour is this picture?');
    await product.waitIdle();
    await product.expectReply('The picture is blue.');
    const [first] = model.requests('main');
    expect(first?.userTextsSinceReply.join('\n'), '保留的图片随用户的问题一起发给模型').toContain('Which colour is this picture?');
    expect(picturesIn(model, first), '模型只收到保留的蓝图，没有已移除的红图').toEqual(['blue.png']);

    await product.restart();
    await product.send('What colour was the picture?');
    await product.waitIdle();
    await product.expectReply('It was blue.');
    const requests = model.requests('main');
    expect(requests, '附图与追问各请求模型一次，重启不重发').toHaveLength(2);
    expect(picturesIn(model, requests[1]), '重启后历史仍只有蓝图，不带已移除的红图').toEqual(['blue.png']);
  },
);
