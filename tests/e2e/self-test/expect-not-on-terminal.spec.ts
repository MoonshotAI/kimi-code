import { held, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('expectNotOnTerminal', {
  positive: {
    'passes when the reply went to a file': {
      run: async ({ product, model, workspace }) => {
        model.script(say('Only for the file.'));
        await product.typeCommand("kimi -p 'Write it down.' > answer.txt");
        await product.expectExitCode(0);
        await product.expectNotOnTerminal('Only for the file.');
        await workspace.expectFile('answer.txt', '• Only for the file.\n\n');
      },
    },
  },
  negative: {
    'fails when the terminal shows the text': {
      run: async ({ product, model }) => {
        model.script(say('Plain to see.'));
        await product.typeCommand("kimi -p 'Say it.'");
        await product.expectExitCode(0);
        await expect(product.expectNotOnTerminal('Plain to see.')).rejects.toThrow('The terminal shows "Plain to see."');
      },
    },
    'fails before the command has ended, when the text may still come': {
      run: async ({ product, model }) => {
        model.script(held('answer', say('Late answer.')));
        await product.typeCommand("kimi -p 'Take your time.'");
        await model.hold('answer').reached();
        await expect(product.expectNotOnTerminal('Late answer.')).rejects.toThrow('wait for its end');
        model.hold('answer').release();
        await product.expectExitCode(0);
        await product.expectOnTerminal('Late answer.');
      },
    },
  },
});
