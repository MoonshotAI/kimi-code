import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const LINES = Array.from({ length: 12 }, (_, index) => `step ${index + 1}`);
const WORKSPACE = { 'steps.txt': `${LINES.join('\n')}\n` };
const EDITED = `${LINES.with(9, 'step ten').join('\n')}\n`;
const CHANGE = { 'steps.txt': { status: 'modified', added: ['step ten'], removed: ['step 10'] } } as const;
const AROUND = ['step 7', 'step 8', 'step 9', 'step 11', 'step 12'];

selfTest('expectUnchangedLines', {
  positive: {
    'sees the lines around an edit, and the hidden ones once they are opened': {
      git: {},
      workspace: WORKSPACE,
      run: async ({ product, model, workspace }) => {
        model.script(say('Ready.'));
        await product.send('Are you ready?');
        await product.waitIdle();
        await workspace.write('steps.txt', EDITED);
        await product.expectGitChanges(CHANGE);
        await product.expectUnchangedLines('steps.txt', AROUND);
        await product.expandUnchangedLines('steps.txt', LINES.slice(0, 6));
        await product.expectUnchangedLines('steps.txt', [...LINES.slice(0, 6), ...AROUND]);
      },
    },
  },
  negative: {
    'fails when a line is hidden, or shown without being named': {
      git: {},
      workspace: WORKSPACE,
      run: async ({ product, model, workspace }) => {
        await expect(product.expectUnchangedLines('steps.txt', [])).rejects.toThrow('needs the unchanged lines on screen');
        model.script(say('Ready.'));
        await product.send('Are you ready?');
        await product.waitIdle();
        await workspace.write('steps.txt', EDITED);
        await product.expectGitChanges(CHANGE);
        await expect(product.expectUnchangedLines('steps.txt', ['step 6', ...AROUND])).rejects.toThrow('missing ["step 6"], unexpected []');
        await expect(product.expectUnchangedLines('steps.txt', AROUND.slice(1))).rejects.toThrow('missing [], unexpected ["step 7"]');
      },
    },
  },
});
