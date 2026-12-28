import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const LINES = Array.from({ length: 6_000 }, (_, index) => `Row ${index + 1} of the export, long enough to fill the pipe before anyone reads it.`);

scenario(
  'a user looks at only the first line of a long answer with head, and the session is there to go on with',
  { onlyOn: ['print'], reason: 'Only the output of kimi -p goes through a pipe to a program that may stop reading.' },
  async ({ product, model }) => {
    model.script(say(LINES.join('\n')), say('There are 6000 rows.'));

    await product.typeCommand("set -o pipefail; kimi -p 'Export every row.' | head -n 1");
    await product.expectExitCode(0);
    await product.expectOnTerminal('• Row 1 of the export');
    await product.expectNotOnTerminal('Row 2 of the export');

    await product.typeCommand("kimi -c -p 'How many rows are there?'", { continues: true });
    await product.expectExitCode(0);
    await product.expectOnTerminal('• There are 6000 rows.');
    expect(model.requests('main')[1]!.texts('assistant'), '接着的对话带着完整的回复，不只是读走的那几行').toEqual([LINES.join('\n')]);
  },
);
