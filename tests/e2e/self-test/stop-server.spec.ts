import { held, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const OFFLINE = 'Are you still there?';

selfTest('stopServer', {
  positive: {
    'stops kimi web while the page stays open, so the next message cannot go out': {
      run: async ({ product, model }) => {
        model.script(say('Here before the stop.'), say('Here again.'));
        await product.send('Check in before the stop.');
        await product.waitIdle();
        await product.expectReply('Here before the stop.');
        await product.stopServer();
        await product.sendWithoutServer(OFFLINE);
        expect(model.requests('main')).toHaveLength(1);
        await product.startServer();
        await product.submit(OFFLINE);
        await product.waitIdle();
        await product.expectReply('Here again.');
      },
    },
  },
  negative: {
    'fails when kimi web is already stopped': {
      run: async ({ product, model }) => {
        model.script(say('Here before the stop.'), say('Back after one stop.'));
        await product.send('Check in before the stop.');
        await product.waitIdle();
        await product.expectReply('Here before the stop.');
        await product.stopServer();
        await expect(product.stopServer()).rejects.toThrow('already stopped');
        await product.startServer();
        await product.send('Are you back?');
        await product.waitIdle();
        await product.expectReply('Back after one stop.');
      },
    },
    'fails while a turn is running': {
      run: async ({ product, model }) => {
        model.script(held('busy', say('Finished before the stop.'), 1));
        await product.send('Take your time.');
        await model.hold('busy').reached();
        await expect(product.stopServer()).rejects.toThrow('needs an idle product');
        model.hold('busy').release();
        await product.waitIdle();
        await product.expectReply('Finished before the stop.');
      },
    },
  },
});
