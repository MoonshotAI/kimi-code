import { read, say, type FileReply, type ModelRequest } from '@moonshot-ai/testkit/model';

import { expect, KIMI, mp4Video, scenario } from '../../support/scenario';

const REFUSED: FileReply = { status: 200, body: { id: 'file-refused', object: 'file', status: 'error', status_details: 'parsing failed' } };
const OUT_OF_ORDER: FileReply = { status: 500, body: { error: { message: 'Internal error', type: 'server_error' } } };

/** What stands in the request where the video would be: the video, a text that says it is missing, or nothing that tells the model. */
function shown(request: ModelRequest): 'video' | 'told' | 'silent' {
  const messages = request.view.messages;
  if (messages.some(({ parts }) => parts.some(({ type }) => type === 'video'))) return 'video';
  return messages.some(({ text }) => /\[video omitted: [^\]]*cannot see/.test(text)) ? 'told' : 'silent';
}

scenario(
  'tells the user and the model that the service refused a video, and does not send the file again, also after a restart',
  {
    onlyOn: ['desktop', 'web', 'tui'],
    reason: 'An editor shows no warnings of a turn; there the model says that it could not see the video.',
    provider: KIMI.provider,
    workspace: { 'damaged.mp4': mp4Video(6) },
    fileService: () => ({ upload: () => REFUSED }),
  },
  async ({ product, model }) => {
    model.script(KIMI.calls('look', read('damaged.mp4')), say('I cannot see the video.'), say('Still not.'), say('No.'));

    await product.send('Watch damaged.mp4.');
    await product.expectNotice('did not accept the video damaged.mp4');
    await product.waitIdle();
    await product.expectReply('I cannot see the video.');
    await product.send('And now?');
    await product.waitIdle();
    await product.expectReply('Still not.');
    await product.restart();
    await product.send('Did you see any of it?');
    await product.waitIdle();
    await product.expectReply('No.');

    expect(model.requests('main').slice(1).map(shown), '每个请求都写明模型看不到这段视频').toEqual(['told', 'told', 'told']);
    expect(model.uploads(), '被拒收的文件只传过一次').toHaveLength(1);
  },
);

scenario(
  'tells the user and the model that an upload failed, and shows the model the video with the next message',
  {
    onlyOn: ['desktop', 'web'],
    reason: 'Only Desktop and Web let the user pick a recording as an attachment.',
    workspace: { 'demo.mp4': mp4Video(6) },
    fileService: () => {
      const answers = [OUT_OF_ORDER];
      return { upload: () => answers.shift() };
    },
  },
  async ({ product, model }) => {
    model.script(say('I cannot see the video.'), say('A login page.'));

    await product.attach('demo.mp4', 'What does this recording show?');
    await product.expectNotice('demo.mp4 could not be uploaded');
    await product.waitIdle();
    await product.expectReply('I cannot see the video.');
    model.expectCacheBreak('the video takes the place of the text that said it was missing', { at: 'history' });
    await product.send('Try again.');
    await product.waitIdle();
    await product.expectReply('A login page.');

    expect(model.requests('main').map(shown), '第一次说明没有传上去，下一条消息就带上了视频').toEqual(['told', 'video']);
  },
);
