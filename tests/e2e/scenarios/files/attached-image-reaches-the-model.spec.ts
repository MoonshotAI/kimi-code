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
  return upload.filename === 'dot.png' && upload.fileContentType === 'image/png' ? 'dot.png' : `${upload.filename} uploaded as ${upload.fileContentType ?? 'no type'}`;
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
    expect(first?.userTextsSinceReply.join('\n')).toContain(question);
    expect(images(first).map((url) => pictureAt(model, url))).toEqual(['dot.png']);

    await product.restart();
    await product.send('What did the picture show?');
    await product.waitIdle();
    await product.expectReply('It was one dot.');
    const requests = model.requests('main');
    expect(requests).toHaveLength(2);
    expect(images(requests[1])).toEqual(images(first));
  },
);
