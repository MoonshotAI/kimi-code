import { bash, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'works in the project the user switches to before sending the first message of a new conversation',
  {
    onlyOn: ['web'],
    reason: 'Desktop picks the folder of a new project in a native dialog; the terminal UI and an ACP editor have no list of projects.',
    workspace: { 'api/port.txt': '8080\n', 'site/port.txt': '3000\n' },
  },
  async ({ product, model }) => {
    model.script(bash('cat port.txt'), say('The api listens on 8080.'));
    await product.newProject('api');
    await product.newProject('site');
    await product.newSessionIn('site');
    await product.chooseDraftProject('api');
    await product.send('Which port does this use?');
    await product.waitIdle();
    await product.expectReply('The api listens on 8080.');
    expect(model.requests('main')[1]?.texts('tool').at(-1), '命令在换过去的项目里执行').toContain('8080');
  },
);
