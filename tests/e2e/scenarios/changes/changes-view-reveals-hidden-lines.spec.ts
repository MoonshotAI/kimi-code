import { say } from '@moonshot-ai/testkit/model';

import { scenario } from '../../support/scenario';

const LINES = Array.from({ length: 80 }, (_, index) => `step ${index + 1}`);
const EDITED = LINES.with(19, 'step twenty').with(44, 'step forty-five').with(74, 'step seventy-five');

scenario(
  'reveals every unchanged line one folded part of the Changes view says it hides, and leaves the other parts folded',
  {
    onlyOn: ['desktop', 'web'],
    reason: 'Only Desktop and Web have the Changes view of the working tree; the terminal UI and an ACP editor have no view of git changes.',
    git: {},
    workspace: { 'steps.txt': `${LINES.join('\n')}\n` },
  },
  async ({ product, model, workspace }) => {
    model.script(say('Ready.'));
    await product.send('Are you ready?');
    await product.waitIdle();
    await workspace.write('steps.txt', `${EDITED.join('\n')}\n`);
    const added = ['step twenty', 'step forty-five', 'step seventy-five'];
    const removed = ['step 20', 'step 45', 'step 75'];
    await product.expectGitChanges({ 'steps.txt': { status: 'modified', added, removed } });

    await product.expandUnchangedLines('steps.txt', LINES.slice(23, 41));
    await product.expectGitChanges({ 'steps.txt': { status: 'modified', added, removed } });

    const longer = `${[...EDITED, 'step 81'].join('\n')}\n`;
    await workspace.write('steps.txt', longer);
    await product.expectGitChanges({ 'steps.txt': { status: 'modified', added: [...added, 'step 81'], removed } });
    await product.expandUnchangedLines('steps.txt', LINES.slice(0, 16));
    await product.expandUnchangedLines('steps.txt', LINES.slice(48, 71));
    await workspace.expectFile('steps.txt', longer);
  },
);
