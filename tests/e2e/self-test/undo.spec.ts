import { held, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('undo', {
  positive: {
    'withdraws the latest prompt with its reply and leaves the earlier turn': {
      run: async ({ product, model }) => {
        model.script(say('The first answer.'), say('The second answer.'), say('The second answer, once more.'));
        await product.send('Ask the first question.');
        await product.waitIdle();
        await product.send('Ask the second question.');
        await product.waitIdle();
        await product.undo();
        await product.expectComposer('Ask the second question.');
        await product.expectReply('The first answer.');
        await expect(product.expectTranscript('Ask the second question.')).rejects.toThrow('did not find');
        await expect(product.expectTranscript('The second answer.')).rejects.toThrow('did not find');
        await product.submit('Ask the second question.');
        await product.waitIdle();
        await product.expectReply('The second answer, once more.');
        const resent = model.requests('main')[2];
        expect(resent?.texts('user').filter((text) => text === 'Ask the second question.')).toHaveLength(1);
        expect(resent?.texts('assistant')).not.toContain('The second answer.');
      },
    },
    'withdraws a prompt the user sent twice, and leaves the earlier one with its long answer': {
      run: async ({ product, model }) => {
        const long = Array.from({ length: 80 }, (_, index) => `Paragraph number ${index + 1}.`).join('\n\n');
        model.script(say(long), say('The short answer.'));
        await product.send('Ask the same question.');
        await product.waitIdle();
        await product.send('Ask the same question.');
        await product.waitIdle();
        await product.undo();
        await product.expectComposer('Ask the same question.');
        await product.expectReply('Paragraph number 80.');
        await expect(product.expectTranscript('The short answer.')).rejects.toThrow('did not find');
      },
    },
    'withdraws from an earlier prompt the user picks, together with every later turn': {
      run: async ({ product, model }) => {
        model.script(say('The first answer.'), say('The second answer.'), say('The third answer.'));
        for (const prompt of ['Ask the first question.', 'Ask the second question.', 'Ask the third question.']) {
          await product.send(prompt);
          await product.waitIdle();
        }
        await product.undo('Ask the second question.');
        await product.expectComposer('Ask the second question.');
        await product.expectReply('The first answer.');
        await expect(product.expectTranscript('The third answer.')).rejects.toThrow('did not find');
      },
    },
    'withdraws from a prompt that is further back than the list of prompts shows at first': {
      run: async ({ product, model }) => {
        const questions = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh'];
        model.script(...questions.map((question) => say(`The ${question} answer.`)));
        for (const question of questions) {
          await product.send(`Ask the ${question} question.`);
          await product.waitIdle();
        }
        await product.undo('Ask the second question.');
        await product.expectComposer('Ask the second question.');
        await product.expectReply('The first answer.');
      },
    },
  },
  negative: {
    'closes the undo picker after searching past the first page for a missing prompt': {
      onlyOn: ['tui'],
      reason: 'Only the terminal searches a scrolling list of prompts.',
      run: async ({ product, model }) => {
        const questions = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh'];
        model.script(...questions.map((question) => say(`The ${question} answer.`)), say('Still here.'));
        for (const question of questions) {
          await product.send(`Ask the ${question} question.`);
          await product.waitIdle();
        }
        await expect(product.undo('Missing question.')).rejects.toThrow(/undo\(\) found no message "Missing question\."[^\n]*\n❯ Ask the first question\./);
        await product.expectComposer('');
        await product.send('Keep going.');
        await product.waitIdle();
        await product.expectReply('Still here.');
        expect(model.requests('main').at(-1)?.texts('assistant')).toEqual(questions.map((question) => `The ${question} answer.`));
      },
    },
    'fails without withdrawing anything for a prompt the conversation does not have': {
      run: async ({ product, model }) => {
        model.script(say('The first answer.'));
        await product.send('Ask the first question.');
        await product.waitIdle();
        await expect(product.undo('Ask the second question.')).rejects.toThrow('"Ask the second question."');
        await product.expectComposer('');
        await product.expectReply('The first answer.');
      },
    },
    'fails when there is no message to withdraw': {
      run: async ({ product }) => {
        await expect(product.undo()).rejects.toThrow('no user message');
        await product.expectComposer('');
      },
    },
    'fails while a turn is running': {
      run: async ({ product, model }) => {
        model.script(held('busy', say('Finished after all.'), 1));
        await product.send('Take your time.');
        await model.hold('busy').reached();
        await expect(product.undo()).rejects.toThrow('needs an idle product');
        model.hold('busy').release();
        await product.waitIdle();
        await product.expectReply('Finished after all.');
      },
    },
  },
});
