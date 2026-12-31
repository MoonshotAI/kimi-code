import { bash, say } from '@moonshot-ai/testkit/model';

import { scenario } from '../../support/scenario';

const COMMAND = "printf 'x\\n' >> log.txt";

scenario(
  'approves one command with Enter and asks again for the same command, until the user approves it for the session with Ctrl/Cmd+Enter',
  { except: { tui: 'approve() already picks between once and for the session with the keys of the terminal UI, and other approval scenarios check both.', acp: 'The editor owns the keyboard.' } },
  async ({ product, model, workspace }) => {
    model.script(bash(COMMAND), bash(COMMAND), bash(COMMAND), say('Logged three times.'));

    await product.send('Log it three times.');
    await product.expectApproval({ name: 'Bash', target: COMMAND });
    await product.approveByKey();
    await product.expectApproval({ name: 'Bash', target: COMMAND });
    await workspace.expectFile('log.txt', 'x\n');
    await product.approveByKey({ for: 'session' });
    await product.waitIdle();
    await product.expectReply('Logged three times.');
    await workspace.expectFile('log.txt', 'x\nx\nx\n');
  },
);
