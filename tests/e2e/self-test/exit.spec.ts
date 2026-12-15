import { held, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('exit', {
  positive: {
    'leaves the terminal UI after a turn': {
      run: async ({ product, model }) => {
        model.script(say('Goodbye from the turn.'));
        await product.send('Say goodbye.');
        await product.waitIdle();
        await product.expectReply('Goodbye from the turn.');
        await product.exit();
      },
    },
    'leaves kimi in a second terminal that talked in a session of its own next to the product': {
      run: async ({ product, model, secondTerminal }) => {
        model.script(say('Hello from the product.'), say('Hello from the terminal.'));
        await product.send('Greet me here.');
        await product.waitIdle();
        await product.expectReply('Hello from the product.');
        const terminal = await secondTerminal();
        await terminal.send('Greet me over there.');
        await terminal.waitIdle();
        await terminal.expectReply('Hello from the terminal.');
        await terminal.exit();
        const keys = new Set(model.promptCache().filter((entry) => entry.role === 'main').map((entry) => entry.cacheKey));
        expect(keys.size).toBe(2);
      },
    },
  },
  negative: {
    'fails while a turn is running': {
      run: async ({ product, model }) => {
        model.script(held('busy', say('Done before leaving.'), 1));
        await product.send('Keep going.');
        await model.hold('busy').reached();
        await expect(product.exit()).rejects.toThrow('while a turn was running');
        model.hold('busy').release();
        await product.waitIdle();
        await product.expectReply('Done before leaving.');
      },
    },
  },
});
