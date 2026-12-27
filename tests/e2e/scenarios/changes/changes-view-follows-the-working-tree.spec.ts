import { bash, edit, say, write } from '@moonshot-ai/testkit/model';

import { scenario } from '../../support/scenario';

const AGENT_CHANGES = {
  'README.md': { status: 'modified', added: ['New intro line.'], removed: ['Old intro line.'] },
  'legacy.txt': { status: 'deleted', removed: ['one', 'two'] },
  'src/greet.ts': { status: 'added', added: ['export const greet = "Hi";'] },
} as const;

scenario(
  'lists in the Changes view what the agent and the user changed in the working tree with their lines, clears it after a commit, and compares later edits with the commit',
  {
    onlyOn: ['desktop', 'web'],
    reason: 'Only Desktop and Web have the Changes view of the working tree; the terminal UI and an ACP editor have no view of git changes.',
    git: {},
    workspace: { 'README.md': '# Demo\nOld intro line.\n', 'legacy.txt': 'one\ntwo\n', 'src/index.ts': "export * from './greet';\n" },
  },
  async ({ product, model, workspace }) => {
    model.script(
      write({ path: 'src/greet.ts', content: 'export const greet = "Hi";\n' }),
      edit({ path: 'README.md', old_string: 'Old intro line.', new_string: 'New intro line.' }),
      bash({ command: 'rm legacy.txt', description: 'Drop the legacy file' }),
      say('Greeter added, intro refreshed, legacy file removed.'),
    );

    await product.setPermissionMode('yolo');
    await product.send('Add a greeter, refresh the intro and drop the legacy file.');
    await product.waitIdle();
    await product.expectReply('Greeter added, intro refreshed, legacy file removed.');
    await product.expectGitChanges(AGENT_CHANGES);

    await workspace.write('notes.txt', 'external note\n');
    await product.expectGitChanges({ ...AGENT_CHANGES, 'notes.txt': { status: 'added', added: ['external note'] } });

    await workspace.git(['add', '-A']);
    await workspace.git(['commit', '-q', '-m', 'Ship the greeter']);
    await product.expectGitChanges({});

    await workspace.write('src/greet.ts', 'export const greet = "Hello";\n');
    await product.expectGitChanges({
      'src/greet.ts': { status: 'modified', added: ['export const greet = "Hello";'], removed: ['export const greet = "Hi";'] },
    });
    await workspace.expectFile('src/greet.ts', 'export const greet = "Hello";\n');
    await workspace.expectFile('README.md', '# Demo\nNew intro line.\n');
    await workspace.expectFile('notes.txt', 'external note\n');
    await workspace.expectMissing('legacy.txt');
  },
);
