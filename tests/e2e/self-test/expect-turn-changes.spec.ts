import { edit, say, write } from '@moonshot-ai/testkit/model';

import { expect, observedMismatch, selfTest } from '../support/scenario';

const README = '# Demo\n\nOld intro line.\nKeep me.\n';
const NEW_README = '# Demo\n\nNew intro line.\nSecond intro line.\nKeep me.\n';
const GREET = 'export const greet = "Hi";\n';
const CHANGED = {
  'README.md': { added: ['New intro line.', 'Second intro line.'], removed: ['Old intro line.'] },
  'src/greet.ts': { added: ['export const greet = "Hi";'] },
};

const CHANGE_TWO_FILES = [
  write({ path: 'src/greet.ts', content: GREET }),
  edit({ path: 'README.md', old_string: 'Old intro line.', new_string: 'New intro line.\nSecond intro line.' }),
  say('Added the greeter and refreshed the intro.'),
];

selfTest('expectTurnChanges', {
  positive: {
    'reads no card before a turn changes a file, then the files the turn wrote and edited with their changed lines': {
      workspace: { 'README.md': README },
      run: async ({ product, model, workspace }) => {
        model.script(say('Nothing to change yet.'), ...CHANGE_TWO_FILES);
        await product.send('Say hi.');
        await product.waitIdle();
        await product.expectTurnChanges({});
        await product.setPermissionMode('yolo');
        await product.send('Add a greeter and refresh the intro.');
        await product.waitIdle();
        await product.expectReply('Added the greeter and refreshed the intro.');
        await product.expectTurnChanges(CHANGED);
        await workspace.expectFile('README.md', NEW_README);
        await workspace.expectFile('src/greet.ts', GREET);
      },
    },
  },
  negative: {
    'fails for a card that lists other files or other lines, and for a card when none was wanted': {
      workspace: { 'README.md': README },
      run: async ({ product, model, workspace }) => {
        await expect(product.expectTurnChanges({ 'README.md': {} })).rejects.toThrow('needs at least one added or removed line');
        model.script(...CHANGE_TWO_FILES);
        await product.setPermissionMode('yolo');
        await product.send('Add a greeter and refresh the intro.');
        await product.waitIdle();
        await expect(
          product.expectTurnChanges({ 'README.md': CHANGED['README.md'] }, { against: CHANGED }),
        ).rejects.toMatchObject(observedMismatch('but the conversation shows a card titled "2 files changed"'));
        await expect(
          product.expectTurnChanges({}, { against: CHANGED }),
        ).rejects.toMatchObject(observedMismatch('wanted no file change card, but the conversation shows a card titled "2 files changed"'));
        await expect(
          product.expectTurnChanges({ ...CHANGED, 'README.md': { added: ['New intro line.', 'Third intro line.'], removed: ['Old intro line.'] } }, { against: CHANGED }),
        ).rejects.toMatchObject(observedMismatch('opened the turn changes of "README.md", which shows:'));
        await product.expectTurnChanges(CHANGED);
        await workspace.expectFile('README.md', NEW_README);
        await workspace.expectFile('src/greet.ts', GREET);
      },
    },
  },
});
