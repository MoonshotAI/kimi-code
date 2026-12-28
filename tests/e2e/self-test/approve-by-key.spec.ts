import { bash, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const COMMAND = "printf 'x\\n' > marker.txt";

selfTest('approveByKey', {
  positive: {
    'approves only the pending command with Enter, so the same command is asked again': {
      run: async ({ product, model, workspace }) => {
        model.script(bash(COMMAND), bash(COMMAND), say('Written twice.'));
        await product.send('Write the marker twice.');
        await product.approveByKey();
        await product.expectApproval({ name: 'Bash', target: COMMAND });
        await product.approveByKey();
        await product.waitIdle();
        await product.expectReply('Written twice.');
        await workspace.expectFile('marker.txt', 'x\n');
      },
    },
    'approves for the session, so the same command is not asked again': {
      run: async ({ product, model, workspace }) => {
        model.script(bash(COMMAND), bash(COMMAND), say('Written twice.'));
        await product.send('Write the marker twice.');
        await product.approveByKey({ for: 'session' });
        await product.waitIdle();
        await product.expectReply('Written twice.');
        await workspace.expectFile('marker.txt', 'x\n');
      },
    },
  },
  negative: {
    'fails when the turn ends without asking for approval': {
      run: async ({ product, model }) => {
        model.script(say('Nothing to approve.'));
        await product.send('Say something.');
        await product.waitIdle();
        await expect(product.approveByKey()).rejects.toThrow('approveByKey() found no approval');
        await product.expectReply('Nothing to approve.');
        expect(model.requests('main')).toHaveLength(1);
      },
    },
  },
});
