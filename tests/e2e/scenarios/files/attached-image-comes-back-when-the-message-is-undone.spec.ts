import { say, type FakeModel, type ModelRequest } from '@moonshot-ai/testkit/model';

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
  'puts the image back in the input together with the text when the user undoes a message, and sends both again',
  {
    onlyOn: ['desktop', 'web'],
    reason: 'Only these windows list attached images above the message input; the terminal UI keeps a placeholder in the text, and an ACP editor keeps its own input.',
    workspace: { 'shots/dot.png': DOT },
    provider: { capabilities: ['image_in'] },
  },
  async ({ product, model }) => {
    const question = 'What is in this picture?';
    model.script(say('Hello.'), say('A single dot.'), say('Still a single dot.'));
    await product.send('Say hello.');
    await product.waitIdle();
    await product.attach('shots/dot.png', question);
    await product.waitIdle();
    await product.expectReply('A single dot.');

    await product.undo();
    await product.expectComposer(question);
    model.expectCacheBreak('undo rewrites the history', { at: 'history', keepsBefore: question });
    await product.submit(question);
    await product.waitIdle();
    await product.expectReply('Still a single dot.');

    const resent = model.requests('main').at(-1);
    expect(resent?.userTextsSinceReply.join('\n'), '重新发送的还是原来的问题').toContain(question);
    expect(pictures(model, resent), '撤销后图片随文字一起回到输入框，重新发送时模型只收到这一张').toEqual(['dot.png']);
  },
);
