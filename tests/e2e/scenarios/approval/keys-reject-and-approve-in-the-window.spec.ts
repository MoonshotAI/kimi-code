import { bash, say } from '@moonshot-ai/testkit/model';

import { scenario } from '../../support/scenario';

const FIRST = "printf 'one\\n' > one.txt";
const SECOND = "printf 'two\\n' > two.txt";

scenario(
  'rejects a command with Esc and approves the next one with Enter, right after sending from the message input',
  {
    except: { tui: 'The terminal UI has its own keys, which approve() and stop() already press.', acp: 'The editor owns the keyboard.' },
  },
  async ({ product, model, workspace }) => {
    model.script(bash(FIRST), say('I left it.'), bash(SECOND), say('I wrote two.txt.'));

    await product.send('Write one.txt.');
    await product.expectApproval({ name: 'Bash', target: FIRST });
    await product.rejectByKey();
    await product.waitIdle();
    await product.expectReply('I left it.');
    await workspace.expectMissing('one.txt');

    await product.send('Write two.txt.');
    await product.expectApproval({ name: 'Bash', target: SECOND });
    await product.approveByKey();
    await product.waitIdle();
    await product.expectTool({ name: 'Bash', target: SECOND, status: 'done' });
    await product.expectReply('I wrote two.txt.');
    await workspace.expectFile('two.txt', 'two\n');
  },
);
