import { held, say, type FakeModel, type ModelRequest } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const DOT = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');

function pictures(model: FakeModel, request: ModelRequest | undefined): readonly string[] {
  return (request?.view.messages ?? [])
    .filter((message) => message.role === 'user')
    .flatMap((message) => message.parts.flatMap((part) => (part.type === 'image' ? [part.url] : [])))
    .map((url) => {
      if (url.startsWith('data:')) return Buffer.from(url.slice(url.indexOf(',') + 1), 'base64').equals(DOT) ? 'dot.png' : `another picture: ${url}`;
      return model.uploads().find((item) => url === `ms://${item.id}`)?.filename ?? `nothing uploaded at ${url}`;
    });
}

scenario(
  'gives a message back to the input with its image when the network drops while the user steers a running turn, and sends both once afterwards',
  {
    onlyOn: ['web'],
    reason: 'Only the page reaches its running turn over a network that can drop.',
    workspace: { 'shots/dot.png': DOT },
    provider: { capabilities: ['image_in'] },
  },
  async ({ product, model }) => {
    const addition = 'Use this picture on the cover.';
    model.script(held('drafting', say(['The notes ', 'are drafted.']), 1), say('The picture is on the cover.'));
    await product.send('Draft the release notes.');
    await model.hold('drafting').reached();
    await product.steerOffline(addition, 'shots/dot.png');
    model.hold('drafting').release();
    await product.waitIdle();
    await product.expectReply('The notes are drafted.');
    await product.expectComposer(addition);

    await product.submit(addition);
    await product.waitIdle();
    await product.expectReply('The picture is on the cover.');
    const requests = model.requests('main');
    expect(requests, '网络恢复后只发出一次').toHaveLength(2);
    expect(requests[1]?.userTextsSinceReply.join('\n'), '模型收到用户原来写的内容').toContain(addition);
    expect(pictures(model, requests[1]), '图片随文字一起回到输入框，再发送时模型只收到这一张').toEqual(['dot.png']);
  },
);
