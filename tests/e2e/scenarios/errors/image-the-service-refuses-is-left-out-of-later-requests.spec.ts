import { read, say, type RequestFacts } from '@moonshot-ai/testkit/model';

import { expect, scenario, solidPng } from '../../support/scenario';

function carriesImage({ view }: Pick<RequestFacts, 'view'>): boolean {
  return view.messages.some((message) => message.parts.some((part) => part.type === 'image'));
}

scenario(
  'answers without an image the model service keeps refusing, and goes on with the conversation, also after a restart',
  { workspace: { 'broken.png': solidPng(16, 12, [200, 30, 30, 255]) } },
  async ({ product, model }) => {
    model.refuseWhile('the service cannot decode the image', carriesImage, { message: 'Invalid request: prepare image failed error, status code: 400, message: failed to decode image: invalid or unsupported image format' });
    model.script(
      read('broken.png'),
      say('I could not see the picture.'),
      say('Please send another one.'),
      say('Still waiting for it.'),
    );

    await product.send('What does broken.png show?');
    await product.waitIdle();
    await product.expectReply('I could not see the picture.');
    await product.send('What now?');
    await product.waitIdle();
    await product.expectReply('Please send another one.');
    await product.restart();
    await product.send('And now?');
    await product.waitIdle();
    await product.expectReply('Still waiting for it.');

    const answered = model.requests('main').filter((request) => request.state === 'finished');
    expect(answered, '每个问题都得到了回答').toHaveLength(4);
    expect(model.requests('main').some((request) => request.state === 'failed' && carriesImage(request)), '前提：带图片的请求被服务拒绝过').toBe(true);
    expect(answered.at(-1)?.texts('user').some((text) => text.includes('What does broken.png show?')), '去掉图片后原来的问题还在').toBe(true);
  },
);
