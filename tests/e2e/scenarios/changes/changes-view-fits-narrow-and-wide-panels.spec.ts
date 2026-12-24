import { say } from '@moonshot-ai/testkit/model';

import { scenario } from '../../support/scenario';

scenario(
  'fits the Changes view to a narrow and a wide panel: unified with the file tree on demand, then side by side with the tree docked',
  {
    onlyOn: ['desktop', 'web'],
    reason: 'Only Desktop and Web have the Changes view of the working tree; the terminal UI and an ACP editor have no view of git changes.',
    git: {},
    workspace: { 'README.md': '# Demo\nOld intro line.\n', 'src/index.ts': "export * from './greet';\n" },
  },
  async ({ product, model, workspace }) => {
    model.script(say('Ready.'));
    await product.send('Are you ready?');
    await product.waitIdle();
    const intro = Array.from({ length: 60 }, (_, i) => `New intro line ${i + 1}.`);
    await workspace.write('README.md', `# Demo\n${intro.join('\n')}\n`);
    await workspace.write('src/greet.ts', 'export const greet = "Hi";\n');
    const changes = {
      'README.md': { status: 'modified', added: intro, removed: ['Old intro line.'] },
      'src/greet.ts': { status: 'added', added: ['export const greet = "Hi";'] },
    } as const;
    await product.expectGitChanges(changes);

    await product.expectChangesLayout('narrow');
    await product.expectGitChanges(changes);
    await product.expectChangesLayout('wide');
    await product.expectGitChanges(changes);
    await workspace.expectFile('README.md', `# Demo\n${intro.join('\n')}\n`);
    await workspace.expectFile('src/greet.ts', 'export const greet = "Hi";\n');
  },
);
