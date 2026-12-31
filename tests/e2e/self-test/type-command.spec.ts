import { held, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('typeCommand', {
  positive: {
    'runs a shell line with a pipe and a redirection in the project folder': {
      workspace: { 'question.txt': 'What is in the pipe?\n' },
      run: async ({ product, model, workspace }) => {
        model.script(say('A question.'));
        await product.typeCommand("cat question.txt | kimi -p --stdin > answer.txt");
        await product.expectExitCode(0);
        expect(model.requests('main')[0]!.userTextsSinceReply.at(-1)).toBe('What is in the pipe?');
        await workspace.expectFile('answer.txt', '• A question.\n\n');
      },
    },
  },
  negative: {
    'fails while the previous command still runs': {
      run: async ({ product, model }) => {
        model.script(held('answer', say('First answer.')));
        await product.typeCommand("kimi -p 'First question.'");
        await model.hold('answer').reached();
        await expect(product.typeCommand("kimi -p 'Second question.'")).rejects.toThrow('needs the previous command to have ended');
        model.hold('answer').release();
        await product.expectExitCode(0);
        await product.expectOnTerminal('First answer.');
      },
    },
    'fails when a line that goes on with a session does not say so': {
      run: async ({ product, model }) => {
        model.script(say('First answer.'));
        await product.typeCommand("kimi -p 'First question.'");
        await product.expectExitCode(0);
        await product.expectOnTerminal('First answer.');
        await expect(product.typeCommand("kimi -c -p 'Second question.'")).rejects.toThrow('continues: true');
      },
    },
  },
});
