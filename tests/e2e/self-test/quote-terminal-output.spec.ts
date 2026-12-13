import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const QUOTED = 'quote-me-from-the-terminal';
const PROMPT = 'What does this line mean?';

selfTest('quoteTerminalOutput', {
  positive: {
    'adds the line to the message, which reaches the model before the typed text': {
      run: async ({ product, model }) => {
        await product.runInTerminal(`echo ${QUOTED}`);
        await product.expectTerminal(QUOTED);
        model.script(say('It is a line your shell printed.'));
        await product.quoteTerminalOutput(QUOTED, PROMPT);
        await product.waitIdle();
        await product.expectReply('It is a line your shell printed.');
        const sent = model.requests('main')[0]?.userTextsSinceReply.join('\n') ?? '';
        expect(sent).toContain(QUOTED);
        expect(sent.indexOf(QUOTED)).toBeLessThan(sent.indexOf(PROMPT));
      },
    },
  },
  negative: {
    'fails for a line the terminal does not show': {
      run: async ({ product }) => {
        await product.runInTerminal('echo something-else');
        await product.expectTerminal('something-else');
        await expect(product.quoteTerminalOutput(QUOTED, PROMPT)).rejects.toThrow(`quoteTerminalOutput() found no line "${QUOTED}" in the terminal panel`);
      },
    },
  },
});
