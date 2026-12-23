import { bash, say } from '@moonshot-ai/testkit/model';

import { scenario } from '../../support/scenario';

const LONG = Array.from({ length: 60 }, (_, index) => `Finding number ${index + 1}.`).join('\n\n');
const COMMAND = "printf 'done\\n' >> log.txt";

scenario(
  'lets the user look back through the conversation with the wheel while an approval waits, come back down, and approve with a click',
  {
    except: { desktop: 'The mouse of a terminal reaches the CLI as escape sequences; the desktop app gets real clicks.', web: 'The mouse of a terminal reaches the CLI as escape sequences; the page gets real clicks.', acp: 'The editor owns the mouse.' },
    exceptVariants: { regular: 'In regular mode the terminal itself scrolls and selects with the mouse; the CLI never sees it.' },
  },
  async ({ product, model, workspace }) => {
    model.script(say(LONG), bash(COMMAND), say('Logged it.'));
    await product.send('List the findings.');
    await product.waitIdle();
    await product.send('Log that we are done.');
    await product.expectApproval({ name: 'Bash', target: COMMAND });
    await product.scrollBack('Finding number 20.');
    await workspace.expectMissing('log.txt');
    await product.scrollDown('Log that we are done.');
    await product.approveByClick();
    await product.waitIdle();
    await product.expectTool({ name: 'Bash', target: COMMAND, status: 'done' });
    await product.expectReply('Logged it.');
    await workspace.expectFile('log.txt', 'done\n');
  },
);
