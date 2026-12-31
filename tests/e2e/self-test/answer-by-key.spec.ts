import { askUserQuestion, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const QUESTION = 'Which checks should run?';
const ASK = askUserQuestion({ questions: [{ question: QUESTION, header: 'Checks', options: [{ label: 'Lint' }, { label: 'Unit tests' }, { label: 'Smoke test' }], multi_select: true }] });

selfTest('answerByKey', {
  positive: {
    'ticks options with their numbers and submits with Enter': {
      run: async ({ product, model }) => {
        model.script(ASK, say('Noted.'));
        await product.send('Help me choose.');
        await product.answerByKey(['Lint', 'Smoke test']);
        await product.waitIdle();
        expect(model.requests('main')[1]?.texts('tool').map((text) => JSON.parse(text) as unknown)).toEqual([{ answers: { [QUESTION]: 'Lint, Smoke test' } }]);
        await product.expectReply('Noted.');
      },
    },
  },
  negative: {
    'fails without pressing anything when the question does not offer the option': {
      run: async ({ product, model }) => {
        model.script(ASK, say('Noted.'));
        await product.send('Help me choose.');
        await expect(product.answerByKey(['Benchmarks'])).rejects.toThrow('did not find every option');
        await product.answerByKey(['Unit tests']);
        await product.waitIdle();
        expect(model.requests('main')[1]?.texts('tool').map((text) => JSON.parse(text) as unknown)).toEqual([{ answers: { [QUESTION]: 'Unit tests' } }]);
        await product.expectReply('Noted.');
      },
    },
  },
});
