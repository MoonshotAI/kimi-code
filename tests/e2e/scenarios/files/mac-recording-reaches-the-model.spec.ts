import { say, type ModelRequest } from '@moonshot-ai/testkit/model';

import { expect, quickTimeVideo, scenario } from '../../support/scenario';

function videos(request: ModelRequest): number {
  return request.view.messages.flatMap((message) => message.parts).filter((part) => part.type === 'video').length;
}

scenario(
  'shows the model a .mov screen recording, and again with the history after a restart, without uploading it twice',
  {
    onlyOn: ['desktop', 'web'],
    reason: 'Only Desktop and Web let the user pick a recording as an attachment.',
    workspace: { 'recording.mov': quickTimeVideo(6) },
  },
  async ({ product, model }) => {
    model.script(say('The upload button jumps.'), say('In the second second.'));

    await product.attach('recording.mov', 'What goes wrong in this recording?');
    await product.waitIdle();
    await product.expectReply('The upload button jumps.');
    await product.restart();
    await product.send('When does it jump?');
    await product.waitIdle();
    await product.expectReply('In the second second.');

    expect(model.requests('main').map(videos), '重启前后，模型都收到这段录屏').toEqual([1, 1]);
    expect(model.uploads().map(({ state }) => state), '录屏只上传一次，服务读懂了它').toEqual(['stored']);
  },
);
