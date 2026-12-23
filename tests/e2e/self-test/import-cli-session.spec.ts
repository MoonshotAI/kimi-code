import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('importCliSession', {
  positive: {
    'opens the conversation written in a terminal': {
      run: async ({ product, model, secondTerminal }) => {
        model.script(say('Supplies packed.'), say('On the way.'));
        const cli = await secondTerminal();
        await cli.send('Pack the supplies.');
        await cli.waitIdle();
        await cli.exit();
        await product.importCliSession('Pack the supplies.');
        await product.expectTranscript('Supplies packed.');
        await product.send('Where are they?');
        await product.waitIdle();
        await product.expectReply('On the way.');
      },
    },
  },
  negative: {
    'rejects import when there is no CLI session to select': {
      run: async ({ product, model }) => {
        await expect(product.importCliSession('Nothing to import.')).rejects.toThrow('needs one CLI session');
        await product.expectComposer('');
        expect(model.requests('main')).toHaveLength(0);
      },
    },
  },
});
