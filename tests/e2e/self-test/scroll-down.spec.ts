import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const LONG = Array.from({ length: 60 }, (_, index) => `Line number ${index + 1}.`).join('\n\n');

selfTest('scrollDown', {
  positive: {
    'moves a long conversation with the wheel until the text is in view': {
      exceptVariants: { regular: 'In regular mode the terminal itself scrolls and selects with the mouse; the CLI never sees it.' },
      run: async ({ product, model }) => {
        model.script(say(LONG));
        await product.send('Count to sixty.');
        await product.waitIdle();
        await product.scrollBack('Line number 5.');
        await product.scrollDown('Line number 60.');
        expect(model.requests('main')).toHaveLength(1);
      },
    },
  },
  negative: {
    'fails for a text the conversation does not hold': {
      exceptVariants: { regular: 'In regular mode the terminal itself scrolls and selects with the mouse; the CLI never sees it.' },
      run: async ({ product, model }) => {
        model.script(say('A short answer.'));
        await product.send('Answer briefly.');
        await product.waitIdle();
        await expect(product.scrollDown('Line number 99.')).rejects.toThrow('stopped moving before');
        await product.expectReply('A short answer.');
        expect(model.requests('main')).toHaveLength(1);
      },
    },
  },
});
