import { call, say, type FakeModel, type ModelRequest } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const DOT = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');

function toolImages(request: ModelRequest | undefined): readonly string[] {
  return (request?.view.messages ?? [])
    .filter((message) => message.role === 'tool')
    .flatMap((message) => message.parts.flatMap((part) => (part.type === 'image' ? [part.url] : [])));
}

function pictureAt(model: FakeModel, url: string): string {
  if (url.startsWith('data:')) return Buffer.from(url.slice(url.indexOf(',') + 1), 'base64').equals(DOT) ? 'dot.png' : `another picture: ${url}`;
  const upload = model.uploads().find((item) => url === `ms://${item.id}`);
  if (upload === undefined) return `nothing uploaded at ${url}`;
  const isDot =
    upload.fileContentType === 'image/png' &&
    (upload.filename === 'dot.png' || upload.rawBody.includes(DOT.toString('utf8')));
  return isDot ? 'dot.png' : `${upload.filename} uploaded as ${upload.fileContentType ?? 'no type'}`;
}

scenario(
  'reads an image file from the workspace with Read and sends the image to the model',
  {
    except: { acp: "The editor's fs/read_text_file only reads text, so Read opens images from the local filesystem (as ReadMediaFile did), while the ACP driver's expectTool expects fs/read_text_file for every Read." },
    workspace: { 'shots/dot.png': DOT },
    provider: { capabilities: ['image_in'] },
  },
  async ({ product, model }) => {
    const prompt = 'Look at shots/dot.png and tell me what it shows.';
    model.script(call('Read', { path: 'shots/dot.png' }), say('A single dot.'));

    await product.send(prompt);
    await product.waitIdle();

    const [first, second] = model.requests('main');
    expect(first?.tools, '新会话不再单独提供 ReadMediaFile').not.toContain('ReadMediaFile');
    expect(first?.tools, '新会话用 Read 统一读取文件').toContain('Read');
    expect(toolImages(second).map((url) => pictureAt(model, url)), 'Read 读到的图片本身交给了模型').toEqual(['dot.png']);
    await product.expectTool({ name: 'Read', target: 'shots/dot.png', status: 'done' });
    await product.expectReply('A single dot.');
  },
);
