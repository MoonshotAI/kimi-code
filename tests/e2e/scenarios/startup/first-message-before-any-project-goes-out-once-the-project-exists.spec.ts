import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const FIRST = 'Summarise this folder for me.';

scenario(
  'keeps the first message while the product asks the user to create a project, and sends it once in the project the user created',
  {
    withoutProject: true,
    onlyOn: ['web'],
    reason:
      'Desktop creates a project through the native folder picker, which the driver cannot answer; the terminal UI and kimi acp always run in a folder and have no list of projects.',
  },
  async ({ product, model }) => {
    model.script(say('The folder holds a README.'), say('Glad it reached me.'));

    await product.sendWithoutProject(FIRST);
    await product.waitIdle();
    await product.expectReply('The folder holds a README.');

    await product.send('Did my first message arrive once?');
    await product.waitIdle();
    await product.expectReply('Glad it reached me.');
    await product.expectTranscript(FIRST);

    const requests = model.requests('main');
    expect(requests[0]?.userTextsSinceReply, '建好项目后，用户建项目前写好的那段文字发给了模型').toEqual([FIRST]);
    expect(requests[1]?.texts('user').filter((text) => text === FIRST), '这段文字在会话里只出现一次').toHaveLength(1);
  },
);
