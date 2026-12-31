import { bash, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const COMMAND = 'cat port.txt';

scenario(
  'starts a new session in the project the user is working in when there are several, and follows the user to another project',
  {
    onlyOn: ['web'],
    reason: 'Desktop picks the folder of a new project in a native dialog; the terminal UI and an ACP editor have no list of projects.',
    workspace: { 'api/port.txt': '8080\n', 'site/port.txt': '3000\n' },
  },
  async ({ product, model }) => {
    model.script(say('Hello from the api.'), say('Hello from the site.'), bash(COMMAND), say('The site listens on 3000.'), say('Back on the api.'), bash(COMMAND), say('The api listens on 8080.'));
    await product.newProject('api');
    await product.newProject('site');
    await product.newSessionIn('api');
    await product.send('Work on the api.');
    await product.waitIdle();
    await product.newSessionIn('site');
    await product.send('Work on the site.');
    await product.waitIdle();

    await product.newSession();
    await product.send('Which port does this use?');
    await product.waitIdle();
    await product.expectReply('The site listens on 3000.');
    await product.openSession('Work on the api.');
    await product.send('Go on with the api.');
    await product.waitIdle();
    await product.newSession();
    await product.send('And which port does this use?');
    await product.waitIdle();
    await product.expectReply('The api listens on 8080.');

    const outputs = model.requests('main').map((request) => request.texts('tool').at(-1));
    expect(outputs[3], '在 site 的会话里点 New Session，命令读到 site 的文件').toContain('3000');
    expect(outputs[6], '切回 api 的会话再点 New Session，命令读到 api 的文件').toContain('8080');
  },
);
