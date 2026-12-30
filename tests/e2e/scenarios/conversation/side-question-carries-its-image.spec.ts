import { kimiModelOptions, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const DOT = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');

scenario(
  'sends the image attached to a side question along with the question, and keeps it out of the main conversation',
  {
    onlyOn: ['desktop', 'web'],
    reason: 'Only these windows attach an image with a file picker before a side question.',
    workspace: { 'shots/dot.png': DOT },
    // On k3.1-pro a side question does not reuse the prompt cache of the conversation yet, which fails the closing checks.
    provider: kimiModelOptions('k3.2-flash'),
  },
  async ({ product, model }) => {
    const question = 'What does this picture show?';
    model.script(say('Ready for the review.'), say('Nothing else is left.'));
    model.lane('subagent').script(say('It shows a single dot.'));
    await product.send('Get ready for the review.');
    await product.waitIdle();
    await product.expectReply('Ready for the review.');

    await product.addAttachment('shots/dot.png');
    await product.btw(question, 'It shows a single dot.');
    await product.send('Is anything left?');
    await product.waitIdle();
    await product.expectReply('Nothing else is left.');

    const [side] = model.requests('subagent');
    expect(side?.userTextsSinceReply.join('\n'), '旁路请求带着用户的问题').toContain(question);
    const images = (side?.view.messages ?? []).filter((message) => message.role === 'user').flatMap((message) => message.parts.flatMap((part) => (part.type === 'image' ? [part.url] : [])));
    expect(images, '旁路请求只带着用户附上的这一张图').toHaveLength(1);
    const [image = ''] = images;
    const sent = image.startsWith('data:') ? Buffer.from(image.slice(image.indexOf(',') + 1), 'base64').equals(DOT) : model.uploads().find((item) => image === `ms://${item.id}`)?.filename === 'dot.png';
    expect(sent, '模型收到的就是用户附上的 dot.png').toBe(true);
    const main = model.requests('main').at(-1);
    expect(main?.view.messages.flatMap((message) => message.parts.filter((part) => part.type === 'image')), '旁路的图不进主对话').toEqual([]);
  },
);
