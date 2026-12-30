import { bash, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'keeps UI extensions on in a canary build nobody configured, and holds a conversation with them on, also after a restart',
  {
    onlyOn: ['desktop', 'web'],
    reason: 'UI extensions draw pages and panels in the app window; the terminal UI and an editor over ACP have no place for them.',
    releaseChannel: 'canary',
  },
  async ({ product, model, workspace }) => {
    const command = "printf 'canary\\n' > built.txt";
    model.script(bash(command), say('The file is written.'), say('It says canary.'));

    await product.send('Write built.txt.');
    await product.approve();
    await product.waitIdle();
    await product.expectReply('The file is written.');
    await workspace.expectFile('built.txt', 'canary\n');
    await product.expectUiExtensions('on');

    await product.restart();
    await product.send('What does it say?');
    await product.waitIdle();
    await product.expectReply('It says canary.');
    await product.expectUiExtensions('on');

    const requests = model.requests('main');
    expect(requests, '写文件、回复、重启后再问：三个请求').toHaveLength(3);
    expect(requests[2]?.texts('assistant').join('\n'), '重启后的请求带着之前的回复').toContain('The file is written.');
  },
);
