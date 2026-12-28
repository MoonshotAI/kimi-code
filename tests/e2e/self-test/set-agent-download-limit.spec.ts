import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('setAgentDownloadLimit', {
  positive: {
    'changes the limit in Settings and switches it back after a restart': {
      run: async ({ product, model }) => {
        model.script(say('Ready for the next report.'));
        await product.setAgentDownloadLimit('100 MB');
        await product.send('Do you have time to read a report?');
        await product.waitIdle();
        await product.restart();
        await product.setAgentDownloadLimit('1.0 GB');
        await product.expectReply('Ready for the next report.');
      },
    },
  },
  negative: {
    'does not claim a change when the selected limit is already in effect': {
      run: async ({ product, model }) => {
        model.script(say('The report covers June.'));
        await expect(product.setAgentDownloadLimit('1.0 GB')).rejects.toThrow('already 1.0 GB');
        await product.send('Which month is this report about?');
        await product.waitIdle();
        await product.expectReply('The report covers June.');
      },
    },
  },
});
