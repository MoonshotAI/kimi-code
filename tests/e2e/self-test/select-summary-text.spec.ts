import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('selectSummaryText', {
  positive: {
    'opens the summary and drags over one of its paragraphs, then over another in the open panel': {
      run: async ({ product, model }) => {
        model.script(say('Cedar it is.'));
        model.lane('compaction').script(say('The user picked cedar.\n\nThe fence is next.'));
        await product.send('Pick a tree.');
        await product.waitIdle();
        await product.compact();
        await product.selectSummaryText('The user picked cedar.');
        await product.selectSummaryText('The fence is next.');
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
