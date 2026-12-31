import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('selectSummaryText', {
  positive: {
    'opens the summary and drags over a short paragraph, then over one that takes several lines in the open panel': {
      run: async ({ product, model }) => {
        const long = 'The fence along the north side comes next, then the gate, and after that the two of them look at the shed again before anything is painted, because the user wants to see the wood in the rain first.';
        model.script(say('Cedar it is.'));
        model.lane('compaction').script(say(`The user picked cedar.\n\n${long}`));
        await product.send('Pick a tree.');
        await product.waitIdle();
        await product.compact();
        await product.selectSummaryText('The user picked cedar.');
        await product.selectSummaryText(long);
      },
    },
  },
  negative: {
    'does not take a reply in the conversation for the summary': {
      run: async ({ product, model }) => {
        model.script(say('Cedar it is.'));
        model.lane('compaction').script(say('The user picked a tree.'));
        await product.send('Pick a tree.');
        await product.waitIdle();
        await product.compact();
        await expect(product.selectSummaryText('Cedar it is.')).rejects.toThrow('does not show "Cedar it is." once');
        await product.expectTranscript('Cedar it is.');
      },
    },
  },
});
