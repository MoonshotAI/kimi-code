import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('startServer', {
  positive: {
    'starts kimi web again on the same port, and the open page reconnects by itself so the conversation goes on': {
      run: async ({ product, model }) => {
        model.script(say('The first answer.'), say('The answer after the restart.'));
        await product.send('Ask before the stop.');
        await product.waitIdle();
        await product.expectReply('The first answer.');
        await product.stopServer();
        await product.startServer();
        await product.send('Ask after the restart.');
        await product.waitIdle();
        await product.expectReply('The answer after the restart.');
        const requests = model.requests('main');
        expect(requests).toHaveLength(2);
        expect(requests[1]?.texts('user')).toContain('Ask before the stop.');
        expect(requests[1]?.texts('assistant')).toContain('The first answer.');
      },
    },
  },
  negative: {
    'fails when kimi web is still running': {
      run: async ({ product, model }) => {
        await expect(product.startServer()).rejects.toThrow('still running');
        model.script(say('Still answering.'));
        await product.send('Are you still answering?');
        await product.waitIdle();
        await product.expectReply('Still answering.');
      },
    },
  },
});
