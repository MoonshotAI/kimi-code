import { bash, say } from '@moonshot-ai/testkit/model';

import { scenario } from '../../support/scenario';

const COMMAND = "printf 'x\\n' > marker.txt";

scenario(
  'puts an expanded panel back with Esc and leaves the approval that is waiting for the next key',
  {
    onlyOn: ['desktop', 'web'],
    reason: 'Only the windows have a panel that can cover the conversation.',
    workspace: { 'notes.txt': 'Bump the version.\n' },
  },
  async ({ product, model, workspace }) => {
    model.script(say('See [the notes](notes.txt).'), bash(COMMAND), say('Marked.'));
    await product.send('Where are the notes?');
    await product.waitIdle();
    await product.openLinkedFile('the notes', 'Bump the version.');
    await product.send('Write the marker.');
    await product.expectApproval({ name: 'Bash', target: COMMAND });
    await product.expandPanel();
    await product.restorePanelByKey();
    await product.expectApproval({ name: 'Bash', target: COMMAND });
    await product.approve();
    await product.waitIdle();
    await product.expectReply('Marked.');
    await workspace.expectFile('marker.txt', 'x\n');
  },
);
