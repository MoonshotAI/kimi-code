import { say } from '@moonshot-ai/testkit/model';

import { scenario } from '../../support/scenario';

scenario(
  'finds a file in a folder that is still closed by a few letters of its name, and then another one',
  {
    onlyOn: ['desktop', 'web'],
    reason: 'Only the windows have a file tree with a search.',
    workspace: { 'packages/core/src/parseHeader.ts': 'export const header = 1;\n', 'packages/core/src/parseBody.ts': 'export const body = 2;\n', 'readme.txt': 'Start here.\n' },
  },
  async ({ product, model }) => {
    model.script(say('Ready.'));
    await product.send('Hello.');
    await product.waitIdle();
    await product.searchTreeFile('header', 'packages/core/src/parseHeader.ts', 'export const header = 1;');
    await product.searchTreeFile('readme', 'readme.txt', 'Start here.');
    await product.expectReply('Ready.');
  },
);
