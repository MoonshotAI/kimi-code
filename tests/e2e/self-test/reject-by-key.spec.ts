import { bash, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const COMMAND = "printf 'x\\n' > marker.txt";

selfTest('rejectByKey', {
  positive: {
    'rejects the pending command with Esc': {
      run: async ({ product, model, workspace }) => {
        model.script(bash(COMMAND), say('Left alone.'));
        await product.send('Write the marker.');
        await product.rejectByKey();
        await product.waitIdle();
        await product.expectReply('Left alone.');
        await workspace.expectMissing('marker.txt');
      },
    },
  },
  negative: {
    'fails when the turn ends without asking for approval': {
      run: async ({ product, model }) => {
        model.script(say('Nothing to approve.'));
        await product.send('Say something.');
        await product.waitIdle();
        await expect(product.rejectByKey()).rejects.toThrow('rejectByKey() found no approval');
        await product.expectReply('Nothing to approve.');
        expect(model.requests('main')).toHaveLength(1);
      },
    },
  },
});
