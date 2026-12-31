import { held, say, think } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('expectThinkingTime', {
  positive: {
    'reads the time while the model thinks and after the reply': {
      run: async ({ product, model }) => {
        model.script(held('thinking', think(['Look around. ', 'Decide.'], say('Done.')), 1));
        await product.send('Think about it.');
        await product.expectThinkingTime({ running: true, atLeast: 1 });
        model.hold('thinking').release();
        await product.waitIdle();
        await product.expectThinkingTime({ atLeast: 1 });
        await product.expectReply('Done.');
      },
    },
  },
  negative: {
    'fails for another time, for thinking that is already over, and when no time is shown': {
      run: async ({ product, model }) => {
        await expect(product.expectThinkingTime({ atLeast: 0 })).rejects.toThrow('takes whole seconds from 1 up');
        model.script(held('thinking', think(['Look around. ', 'Decide.'], say('Done.')), 1), think('Quick.', say('Done again.')));
        await product.send('Think about it.');
        await product.expectThinkingTime({ running: true, atLeast: 1 });
        model.hold('thinking').release();
        await product.waitIdle();
        await expect(product.expectThinkingTime({ atLeast: 60 })).rejects.toThrow('but the conversation shows "Thinking · ');
        await expect(product.expectThinkingTime({ running: true, atLeast: 1 })).rejects.toThrow('but the conversation shows "Thinking · ');
        await product.send('Answer at once.');
        await product.waitIdle();
        await expect(product.expectThinkingTime({ atLeast: 1 })).rejects.toThrow('but the conversation shows "Thinking".');
        await product.expectReply('Done again.');
      },
    },
  },
});
