import { say } from '@moonshot-ai/testkit/model';

import { scenario } from '../../support/scenario';

const LINES = Array.from({ length: 6_000 }, (_, index) => `Row ${index + 1} of the export, long enough to fill the pipe before anyone reads it.`);

scenario(
  'a long answer reaches a program that reads slowly, down to its last line',
  { onlyOn: ['print'], reason: 'Only the output of kimi -p goes through a pipe to another program.' },
  async ({ product, model, workspace }) => {
    model.script(say(LINES.join('\n')));

    await product.typeCommand("set -o pipefail; kimi -p 'Export every row.' | (sleep 3; cat) > rows.txt");
    await product.expectExitCode(0);

    await workspace.expectFile('rows.txt', `• ${LINES.join('\n  ')}\n\n`);
    await product.expectOnTerminal('To resume this session: kimi -r session_');
  },
);
