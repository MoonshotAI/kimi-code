import { say, withUsage } from '@moonshot-ai/testkit/model';

import { expect, reportedContext, selfTest, selfTestCase } from '../support/scenario';

const TERMINAL_LAGS = 'The terminal UI shows the context of the reply before the latest until it is restarted, so only the case after a restart runs there; give the terminal this case back once its status line counts the latest reply.';

selfTest('expectContextUsage', {
  positive: {
    'sees the tokens the model reported after a restart': {
      run: async ({ product, model }) => {
        model.script(withUsage({ input: 60_000 }, say('Ready.')));
        await product.send('Are you ready?');
        await product.waitIdle();
        await product.expectReply('Ready.');
        await product.restart();
        await product.expectContextUsage(reportedContext(model.requests('main').at(-1)));
      },
    },
    'sees the tokens the model reported for each reply as it ends': selfTestCase({ except: { tui: TERMINAL_LAGS } }, async ({ product, model }) => {
      model.script(say('Ready.'), withUsage({ input: 60_000 }, say('Still ready.')));
      await product.send('Are you ready?');
      await product.waitIdle();
      await product.expectContextUsage(reportedContext(model.requests('main').at(-1)));
      await product.send('And now?');
      await product.waitIdle();
      await product.expectContextUsage(reportedContext(model.requests('main').at(-1)));
    }),
  },
  negative: {
    'fails when the shown usage is not what the model reported': {
      run: async ({ product, model }) => {
        model.script(say('Ready.'));
        await product.send('Are you ready?');
        await product.waitIdle();
        await product.expectReply('Ready.');
        await expect(product.expectContextUsage(reportedContext(model.requests('main').at(-1)) * 2)).rejects.toThrow('expectContextUsage() wanted');
      },
    },
  },
});
