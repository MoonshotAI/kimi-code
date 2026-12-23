import { say } from '@moonshot-ai/testkit/model';

import { scenario } from '../../support/scenario';

scenario(
  'keeps every folder the user picks for a new project, also after a restart',
  {
    onlyOn: ['web'],
    reason: 'Desktop picks the folders of a new project in a native dialog; the terminal UI and an ACP editor have no list of projects.',
    workspace: { 'api/port.txt': '8080\n', 'site/port.txt': '3000\n', 'docs/port.txt': '4000\n' },
  },
  async ({ product, model, workspace }) => {
    model.script(say('Ready to compare the ports.'), say('They all differ.'));
    await product.newProject('api', 'site', 'docs');
    await product.newSessionIn('api');
    await product.send('Get ready to compare the ports.');
    await product.waitIdle();
    await product.expectReply('Ready to compare the ports.');
    await product.previewTreeFile('port.txt', '8080');
    await product.previewTreeFile('port.txt', '3000', workspace.path('site'));
    await product.previewTreeFile('port.txt', '4000', workspace.path('docs'));

    await product.restart();
    await product.expectReply('Ready to compare the ports.');
    await product.previewTreeFile('port.txt', '3000', workspace.path('site'));
    await product.send('Do the ports differ?');
    await product.waitIdle();
    await product.expectReply('They all differ.');
  },
);
