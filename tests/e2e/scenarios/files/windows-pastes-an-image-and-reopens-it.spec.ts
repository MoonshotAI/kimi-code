import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario, solidPng } from '../../support/scenario';

scenario(
  'sends an image pasted with Alt+V on Windows and keeps it in the conversation after reopening',
  {
    onlyOn: ['tui'],
    reason: 'Only the Windows terminal UI uses Alt+V for the native image clipboard.',
    exceptPlatforms: { linux: 'Linux uses a different clipboard and shortcut.', darwin: 'macOS uses a different clipboard and shortcut.' },
    workspace: { 'sample.png': solidPng(23, 17, [200, 30, 45, 255]) },
    windowsClipboard: 'sample.png',
    provider: { capabilities: ['image_in'] },
  },
  async ({ product, model }) => {
    const first = 'Describe this sample.';
    const next = 'Is the background uniform?';
    model.script(say('It is a rectangle.'), say('The background is uniform.'));
    await product.pasteWindowsImage(first, 23, 17);
    await product.waitIdle();
    await product.expectReply('It is a rectangle.');
    await product.restart();
    await product.expectTranscript('It is a rectangle.');
    await product.send(next);
    await product.waitIdle();
    await product.expectReply('The background is uniform.');
    const requests = model.requests('main');
    expect(requests, '粘贴和重开后追问各发送一次').toHaveLength(2);
    expect(requests[0]?.firstUserText, '原始问题随粘贴图片一起到达模型').toContain(first);
    const images = requests.map(request => request.view.messages.filter(m => m.role === 'user').flatMap(m => m.parts.filter(part => part.type === 'image')));
    expect(images[0], '首次发送只含一张图片').toHaveLength(1);
    expect(images[1], '重开后的用户历史保留同一张图且不重复').toEqual(images[0]);
    expect(requests[1]?.userTextsSinceReply, '追问本身不重复粘贴').toEqual([next]);
  },
);
