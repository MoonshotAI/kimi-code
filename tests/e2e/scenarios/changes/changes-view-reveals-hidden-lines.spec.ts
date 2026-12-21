import { say } from '@moonshot-ai/testkit/model';

import { scenario } from '../../support/scenario';

const LINES = Array.from({ length: 40 }, (_, index) => `step ${index + 1}`);
const EDITED = LINES.with(19, 'step twenty');

scenario(
  'reveals every unchanged line the Changes view says it hides with one click',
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
    const changes = { 'steps.txt': { status: 'modified', added: ['step twenty'], removed: ['step 20'] } } as const;
    await product.expectGitChanges(changes);

    await product.expandUnchangedLines('steps.txt', LINES.slice(0, 16));
    await product.expectGitChanges(changes);
    await workspace.expectFile('steps.txt', `${EDITED.join('\n')}\n`);
  },
);
