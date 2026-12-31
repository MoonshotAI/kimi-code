import { say } from '@moonshot-ai/testkit/model';

import { scenario } from '../../support/scenario';

scenario(
  'opens the summary of a compacted conversation beside it and lets the user select its text to copy, also after a restart',
  {
    onlyOn: ['desktop', 'web'],
    reason: 'The terminal UI leaves selecting text to the terminal, and an ACP editor draws its own conversation.',
    noRequestAfterRebuild: 'The scenario reads the summary that the conversation already has; the scenarios of the cache folder compare the requests after a compaction.',
  },
  async ({ product, model }) => {
    const summary = 'The user and the agent agreed on parser.ts and emitter.ts.';
    model.script(say('We will use parser.ts and emitter.ts.'));
    model.lane('compaction').script(say(`${summary}\n\n- parser.ts comes first.`));

    await product.send('Agree on the file names.');
    await product.waitIdle();
    await product.compact();
    await product.selectSummaryText(summary);

    await product.restart();
    await product.selectSummaryText(summary);
  },
);
