import { say } from '@moonshot-ai/testkit/model';

import { scenario } from '../../support/scenario';

const LINES = Array.from({ length: 80 }, (_, index) => `step ${index + 1}`);
const HEADING = ['Steps', 'one per line', 'in order'];
const EDITED = LINES.with(19, 'step twenty').with(44, 'step forty-five');
const added = ['step twenty', 'step forty-five'];
const removed = ['step 20', 'step 45'];
const OPENED = [...LINES.slice(16, 19), ...LINES.slice(20, 44), ...LINES.slice(45, 48)];

scenario(
  'keeps the unchanged lines the user opened in the Changes view open after comparing with another base and coming back',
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
    await workspace.git(['branch', 'older']);
    await workspace.write('steps.txt', `${[...HEADING, ...LINES].join('\n')}\n`);
    await workspace.git(['commit', '-am', 'Add a heading']);
    await workspace.write('steps.txt', `${[...HEADING, ...EDITED].join('\n')}\n`);
    await product.expectGitChanges({ 'steps.txt': { status: 'modified', added, removed } });

    await product.selectChangesScope('branch');
    await product.expectGitChanges({ 'steps.txt': { status: 'modified', added, removed } });
    await product.expandUnchangedLines('steps.txt', LINES.slice(23, 41));
    await product.expectUnchangedLines('steps.txt', OPENED);

    await product.compareChangesWith('older', 'found');
    await product.expectGitChanges({ 'steps.txt': { status: 'modified', added: [...HEADING, ...added], removed } });
    await product.compareChangesWith('main', 'found');
    await product.expectGitChanges({ 'steps.txt': { status: 'modified', added, removed } });
    await product.expectUnchangedLines('steps.txt', OPENED);
  },
);
