import { say, type FakeModel, type ModelRequest } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const DOT = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');

function images(request: ModelRequest | undefined): readonly string[] {
  return (request?.view.messages ?? []).filter((message) => message.role === 'user').flatMap((message) => message.parts.flatMap((part) => (part.type === 'image' ? [part.url] : [])));
}

function pictureAt(model: FakeModel, url: string): string {
  if (url.startsWith('data:')) return Buffer.from(url.slice(url.indexOf(',') + 1), 'base64').equals(DOT) ? 'dot.png' : `another picture: ${url}`;
  const upload = model.uploads().find((item) => url === `ms://${item.id}`);
  if (upload === undefined) return `nothing uploaded at ${url}`;
  const isDot =
    upload.fileContentType === 'image/png' &&
    (upload.filename === 'dot.png' ||
      (upload.filename === 'image.png' && upload.rawBody.includes(DOT.toString('utf8'))));
  return isDot ? 'dot.png' : `${upload.filename} uploaded as ${upload.fileContentType ?? 'no type'}`;
}

scenario(
  'sends an image the user attaches with the file picker to the model, and still sends the image itself after a restart',
  {
    except: { tui: 'The terminal UI has no file picker: it attaches only an image pasted from the clipboard, which pasted-image-reaches-the-model covers.' },
    workspace: { 'shots/dot.png': DOT },
    provider: { capabilities: ['image_in'] },
  },
  async ({ product, model }) => {
    const question = 'What is in this picture?';
    model.script(say('A single dot.'), say('It was one dot.'));

    await product.attach('shots/dot.png', question);
    await product.waitIdle();
    await product.expectReply('A single dot.');
    const [first] = model.requests('main');
    expect(first?.userTextsSinceReply.join('\n'), '图片随用户的问题一起发给模型').toContain(question);
    expect(images(first).map((url) => pictureAt(model, url)), '模型收到的正是用户附上的 dot.png').toEqual(['dot.png']);

    await product.restart();
    await product.send('What did the picture show?');
    await product.waitIdle();
    await product.expectReply('It was one dot.');
    const requests = model.requests('main');
    expect(requests, '附图与追问各请求模型一次，重启不重发').toHaveLength(2);
    expect(images(requests[1]), '重启后的历史保留同一张图片及其写法').toEqual(images(first));
  },
);
