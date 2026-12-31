import { bash, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const COMMAND = 'cat port.txt';

scenario(
  'starts a conversation in the project whose button the user presses, and keeps each conversation in its own folder after a restart',
  {
    onlyOn: ['web'],
    reason: 'Desktop picks the folder of a new project in a native dialog; the terminal UI and an ACP editor have no list of projects.',
    workspace: { 'api/port.txt': '8080\n', 'site/port.txt': '3000\n' },
  },
  async ({ product, model }) => {
    model.script(bash(COMMAND), say('The api listens on 8080.'), bash(COMMAND), say('The site listens on 3000.'), bash(COMMAND), say('Still 8080.'));
    await product.newProject('api');
    await product.newProject('site');

    await product.newSessionIn('api');
    await product.send('Which port does the api use?');
    await product.waitIdle();
    await product.expectReply('The api listens on 8080.');
    await product.newSessionIn('site');
    await product.send('Which port does the site use?');
    await product.waitIdle();
    await product.expectReply('The site listens on 3000.');

    await product.restart();
    await product.openSession('Which port does the api use?');
    await product.send('Check it again.');
    await product.waitIdle();
    await product.expectReply('Still 8080.');

    const outputs = model.requests('main').map((request) => request.texts('tool').at(-1));
    expect(outputs[1], '在 api 项目里新建的会话读到 api 的文件').toContain('8080');
    expect(outputs[3], '在 site 项目里新建的会话读到 site 的文件').toContain('3000');
    expect(outputs[5], '重启后回到 api 的会话，命令仍在 api 的文件夹里执行').toContain('8080');
  },
);
