import { say, type ModelRequest } from '@moonshot-ai/testkit/model';

import { expect, scenario, solidPng } from '../../support/scenario';

function userImages(request: ModelRequest | undefined): number {
  return (request?.view.messages ?? []).filter((message) => message.role === 'user').flatMap((message) => message.parts).filter((part) => part.type === 'image').length;
}

scenario(
  'sends an image pasted into the terminal to a model that reads images, and sends it again with the history after a restart',
  {
    workspace: { 'screenshot.png': solidPng(16, 12, [200, 30, 30, 255]) },
    provider: { capabilities: ['image_in'] },
    onlyOn: ['tui'],
    reason: 'Only the terminal UI pastes an image from the clipboard; Desktop, Web and an editor attach it, which attached-image-reaches-the-model covers.',
    exceptPlatforms: {
      win32: 'On Windows the terminal UI reads images only through the native clipboard module, and a test cannot stand in for it without taking over the real clipboard.',
    },
  },
  async ({ product, model }) => {
    model.script(say('A red rectangle.'), say('Still a red rectangle.'));

    await product.pasteImage('screenshot.png', 'What is in this screenshot?');
    await product.waitIdle();
    await product.expectReply('A red rectangle.');

    await product.restart();
    await product.expectTranscript('What is in this screenshot?');
    await product.send('And now?');
    await product.waitIdle();
    await product.expectReply('Still a red rectangle.');

    const requests = model.requests('main');
    expect(requests, '粘图与重启后的追问各请求模型一次').toHaveLength(2);
    expect(requests[0]?.firstUserText, '粘贴的图片随用户的问题一起发给模型').toContain('What is in this screenshot?');
    expect(requests.map(userImages), '重启前后的请求都保留一张粘贴图片').toEqual([1, 1]);
  },
);
