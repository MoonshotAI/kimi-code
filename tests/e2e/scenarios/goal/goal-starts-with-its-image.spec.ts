import { say, updateGoal } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const DOT = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');

scenario(
  'sends the image attached to a /goal command along with the objective',
  {
    onlyOn: ['desktop', 'web'],
    reason: 'Only these windows attach an image with a file picker before a command.',
    workspace: { 'shots/dot.png': DOT },
    provider: { capabilities: ['image_in'] },
  },
  async ({ product, model }) => {
    const objective = 'Rebuild the page shown in this picture';
    model.script(updateGoal('complete'), say('The page is rebuilt.'));
    await product.addAttachment('shots/dot.png');
    await product.startGoal(objective, 'command');
    await product.waitIdle();
    await product.expectReply('The page is rebuilt.');
    await product.expectGoal('none');

    const [first] = model.requests('main');
    expect(first?.userTextsSinceReply.join('\n'), '模型收到目标原文').toContain(objective);
    const images = (first?.view.messages ?? []).filter((message) => message.role === 'user').flatMap((message) => message.parts.flatMap((part) => (part.type === 'image' ? [part.url] : [])));
    expect(images, '开始目标的请求只带着用户附上的这一张图').toHaveLength(1);
    const [image = ''] = images;
    const sent = image.startsWith('data:') ? Buffer.from(image.slice(image.indexOf(',') + 1), 'base64').equals(DOT) : model.uploads().find((item) => image === `ms://${item.id}`)?.filename === 'dot.png';
    expect(sent, '模型收到的就是用户附上的 dot.png').toBe(true);
  },
);
