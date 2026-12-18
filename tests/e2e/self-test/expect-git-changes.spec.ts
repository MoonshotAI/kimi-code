import { bash, edit, say, write } from '@moonshot-ai/testkit/model';

import { expect, observedMismatch, selfTest } from '../support/scenario';

const WORKSPACE = { 'README.md': '# Demo\nOld intro line.\n', 'legacy.txt': 'one\ntwo\n', 'src/index.ts': "export * from './greet';\n" };
const GREET = 'export const greet = "Hi";\n';
const CHANGED = {
  'README.md': { status: 'modified', added: ['New intro line.'], removed: ['Old intro line.'] },
  'legacy.txt': { status: 'deleted', removed: ['one', 'two'] },
  'src/greet.ts': { status: 'added', added: ['export const greet = "Hi";'] },
} as const;

const CHANGE_THREE_FILES = [
  write({ path: 'src/greet.ts', content: GREET }),
  edit({ path: 'README.md', old_string: 'Old intro line.', new_string: 'New intro line.' }),
  bash({ command: 'rm legacy.txt', description: 'Drop the legacy file' }),
  say('Greeter added, intro refreshed, legacy file removed.'),
];

selfTest('expectGitChanges', {
  positive: {
    'reads a clean working tree, then the files a turn added, edited and deleted, then a clean tree again after a commit': {
      git: {},
      workspace: WORKSPACE,
      run: async ({ product, model, workspace }) => {
        model.script(say('Ready.'), ...CHANGE_THREE_FILES);
        await product.send('Are you ready?');
        await product.waitIdle();
        await product.expectGitChanges({});
        await product.setPermissionMode('yolo');
        await product.send('Add a greeter, refresh the intro and drop the legacy file.');
        await product.waitIdle();
        await product.expectGitChanges(CHANGED);
        await workspace.git(['add', '-A']);
        await workspace.git(['commit', '-q', '-m', 'Ship the greeter']);
        await product.expectGitChanges({});
        await workspace.expectFile('README.md', '# Demo\nNew intro line.\n');
        await workspace.expectFile('src/greet.ts', GREET);
        await workspace.expectMissing('legacy.txt');
      },
    },
  },
  negative: {
    'fails for a list with other files or statuses, for a diff with other lines, and for a clean tree when files changed': {
      git: {},
      workspace: WORKSPACE,
      run: async ({ product, model, workspace }) => {
        await expect(product.expectGitChanges({ 'README.md': { status: 'added', removed: ['Old intro line.'] } })).rejects.toThrow('cannot show removed lines in the added file');
        model.script(...CHANGE_THREE_FILES);
        await product.setPermissionMode('yolo');
        await product.send('Add a greeter, refresh the intro and drop the legacy file.');
        await product.waitIdle();
        await expect(
          product.expectGitChanges({ ...CHANGED, 'README.md': { status: 'added', added: ['New intro line.'] } }, { against: CHANGED }),
        ).rejects.toMatchObject(observedMismatch('but it shows "3 files" listing'));
        await expect(
          product.expectGitChanges({}, { against: CHANGED }),
        ).rejects.toMatchObject(observedMismatch('but it shows "3 files" listing'));
        await expect(
          product.expectGitChanges({ ...CHANGED, 'README.md': { status: 'modified', added: ['Newer intro line.'], removed: ['Old intro line.'] } }, { against: CHANGED }),
        ).rejects.toMatchObject(observedMismatch('opened the Changes diff of "README.md", which shows:'));
        await product.expectGitChanges(CHANGED);
        await workspace.expectFile('README.md', '# Demo\nNew intro line.\n');
        await workspace.expectFile('src/greet.ts', GREET);
        await workspace.expectMissing('legacy.txt');
      },
    },
  },
});
