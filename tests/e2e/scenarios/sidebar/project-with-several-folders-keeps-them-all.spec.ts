import { say } from '@moonshot-ai/testkit/model';

import { scenario } from '../../support/scenario';

scenario(
  'keeps every folder the user picks for a new project, also after a restart',
  {
    onlyOn: ['web'],
    reason: 'Desktop picks the folders of a new project in a native dialog; the terminal UI and an ACP editor have no list of projects.',
    workspace: { 'api/port.txt': '8080\n', 'site/host.txt': 'orchard\n', 'docs/guide.txt': 'Start here\n' },
  },
  async ({ product, model, workspace }) => {
    model.script(say('Ready for the three folders.'), say('Nothing is missing.'));
    await product.newProject('api', 'site', 'docs');
    await product.newSessionIn('api');
    await product.send('Get ready for the three folders.');
    await product.waitIdle();
    await product.expectReply('Ready for the three folders.');
    await product.previewTreeFile('port.txt', '8080');
    await product.previewTreeFile('host.txt', 'orchard', workspace.path('site'));
    await product.previewTreeFile('guide.txt', 'Start here', workspace.path('docs'));

    await product.restart();
    await product.expectReply('Ready for the three folders.');
    await product.previewTreeFile('host.txt', 'orchard', workspace.path('site'));
    await product.previewTreeFile('guide.txt', 'Start here', workspace.path('docs'));
    await product.send('Is anything missing?');
    await product.waitIdle();
    await product.expectReply('Nothing is missing.');
  },
);
