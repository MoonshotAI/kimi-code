import { say } from '@moonshot-ai/testkit/model';

import { scenario } from '../../support/scenario';

scenario(
  'keeps the files a conversation has open while the user visits another one, shows what changed on disk, and closes only the tab the user closes',
  {
    onlyOn: ['desktop', 'web'],
    reason: 'Only the windows open files in tabs beside the conversation.',
    workspace: { 'src/alpha.ts': 'const alpha = 1;\n', 'src/beta.ts': 'const beta = 2;\n' },
  },
  async ({ product, model, workspace }) => {
    model.script(say('See [alpha](src/alpha.ts) and [beta](src/beta.ts).'), say('Nothing to open here.'), say('Glad to help.'));
    await product.send('Where are the constants?');
    await product.waitIdle();
    await product.openLinkedFile('alpha', 'const alpha = 1;');
    await product.openLinkedFile('beta', 'const beta = 2;');
    await product.expectPanelTabs(['alpha.ts', 'beta.ts'], 'beta.ts');

    await product.newSession();
    await product.send('Talk about something else.');
    await product.waitIdle();
    await product.expectPanelTabs([]);

    await product.openSession('Where are the constants?');
    await product.expectPanelTabs(['alpha.ts', 'beta.ts'], 'beta.ts');
    await product.expectOpenFile('const beta = 2;');
    await product.switchPanelTab('alpha.ts', 'const alpha = 1;');
    await workspace.write('src/beta.ts', 'const beta = 20;\n');
    await product.switchPanelTab('beta.ts', 'const beta = 20;');

    await product.closePanelTab('beta.ts');
    await product.expectPanelTabs(['alpha.ts'], 'alpha.ts');
    await product.expectOpenFile('const alpha = 1;');
    await product.closePanelTab('alpha.ts');
    await product.expectPanelTabs([]);
    await product.send('Thanks.');
    await product.waitIdle();
    await product.expectReply('Glad to help.');
  },
);
