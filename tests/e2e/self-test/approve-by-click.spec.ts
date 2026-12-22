import { bash, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const COMMAND = "printf 'x\\n' > marker.txt";

selfTest('approveByClick', {
  positive: {
    'approves the pending command with the mouse': {
      exceptVariants: { regular: 'In regular mode the terminal itself scrolls and selects with the mouse; the CLI never sees it.' },
      run: async ({ product, model, workspace }) => {
        model.script(bash(COMMAND), say('Written.'));
        await product.send('Write the marker.');
        await product.approveByClick();
        await product.waitIdle();
        await product.expectTool({ name: 'Bash', target: COMMAND, status: 'done' });
        await workspace.expectFile('marker.txt', 'x\n');
      },
    },
  },
  negative: {
    'fails when the turn ends without asking for approval': {
      exceptVariants: { regular: 'In regular mode the terminal itself scrolls and selects with the mouse; the CLI never sees it.' },
      run: async ({ product, model }) => {
        model.script(say('Nothing to approve.'));
        await product.send('Say something.');
        await product.waitIdle();
        await expect(product.approveByClick()).rejects.toThrow('approveByClick()');
        await product.expectReply('Nothing to approve.');
        expect(model.requests('main')).toHaveLength(1);
      },
    },
  },
});
