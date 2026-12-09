import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest, selfTestCase } from '../support/scenario';

const ADDS_BACK_IN_A_PAGE_DIALOG = 'Only the Web interface adds the folder back through a page dialog; Desktop uses the native folder picker.';
const ONLY_PROJECT_LEFT_GONE = 'Desktop cannot add the folder back from the page, so its case ends with no project; the Web case adds it back instead.';

selfTest('removeWorkspace', {
  positive: {
    'removes the project from the sidebar and leaves its folder alone': selfTestCase({ onlyOn: ['web'], reason: ADDS_BACK_IN_A_PAGE_DIALOG, workspace: { 'notes.txt': 'keep me\n' } }, async ({ product, model, workspace }) => {
      model.script(say('The first answer.'), say('Back again.'));
      await product.send('Ask the first question.');
      await product.waitIdle();
      await product.removeWorkspace();
      await workspace.expectFile('notes.txt', 'keep me\n');
      await product.addWorkspace();
      await product.send('Are you back?');
      await product.waitIdle();
      await product.expectReply('Back again.');
    }),
    'removes the only project and its sessions from the sidebar and leaves its folder alone': selfTestCase(
      { onlyOn: ['desktop'], reason: ONLY_PROJECT_LEFT_GONE, workspace: { 'notes.txt': 'keep me\n' } },
      async ({ product, model, workspace }) => {
        model.script(say('The first answer.'));
        await product.send('Ask the first question.');
        await product.waitIdle();
        await product.removeWorkspace();
        await product.expectSessions([]);
        await workspace.expectFile('notes.txt', 'keep me\n');
      },
    ),
  },
  negative: {
    'fails when the project is no longer in the sidebar': {
      run: async ({ product, model }) => {
        model.script(say('The first answer.'));
        await product.send('Ask the first question.');
        await product.waitIdle();
        await product.expectReply('The first answer.');
        await product.removeWorkspace();
        await expect(product.removeWorkspace()).rejects.toThrow('found no project');
      },
    },
  },
});
