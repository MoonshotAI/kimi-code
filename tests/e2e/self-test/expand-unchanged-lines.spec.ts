import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const LINES = Array.from({ length: 12 }, (_, index) => `step ${index + 1}`);
const WORKSPACE = { 'steps.txt': `${LINES.join('\n')}\n` };
const EDITED = `${LINES.with(9, 'step ten').join('\n')}\n`;

selfTest('expandUnchangedLines', {
  positive: {
    'reveals the lines above an edit': {
      git: {},
      workspace: WORKSPACE,
      run: async ({ product, model, workspace }) => {
        model.script(say('Ready.'));
        await product.send('Are you ready?');
        await product.waitIdle();
        await workspace.write('steps.txt', EDITED);
        await product.expectGitChanges({ 'steps.txt': { status: 'modified', added: ['step ten'], removed: ['step 10'] } });
        await product.expandUnchangedLines('steps.txt', LINES.slice(0, 6));
      },
    },
  },
  negative: {
    'fails when the hidden lines are others or their number differs': {
      git: {},
      workspace: WORKSPACE,
      run: async ({ product, model, workspace }) => {
        await expect(product.expandUnchangedLines('steps.txt', [])).rejects.toThrow('needs the unchanged lines to reveal');
        model.script(say('Ready.'));
        await product.send('Are you ready?');
        await product.waitIdle();
        await workspace.write('steps.txt', EDITED);
        await product.expectGitChanges({ 'steps.txt': { status: 'modified', added: ['step ten'], removed: ['step 10'] } });
        await expect(product.expandUnchangedLines('steps.txt', LINES.slice(0, 5))).rejects.toThrow('could not press "5 unchanged lines"');
        await expect(product.expandUnchangedLines('steps.txt', [...LINES.slice(0, 5), 'another step'])).rejects.toThrow('but it still hides ["another step"]');
      },
    },
  },
});
