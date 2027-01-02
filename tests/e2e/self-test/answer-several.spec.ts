import { askUserQuestion, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const QUESTION = 'Which checks should run?';
const OPTIONS = [{ label: 'Lint' }, { label: 'Unit tests' }, { label: 'Smoke test' }];
const ASK = askUserQuestion({ questions: [{ question: QUESTION, header: 'Checks', options: OPTIONS, multi_select: true }] });

selfTest('answerSeveral', {
  positive: {
    'ticks the options and the model gets them all as the answer': {
      exceptVariants: { 'bare-editor': 'An editor without forms gets a permission request, which takes a single option.' },
      run: async ({ product, model }) => {
        model.script(ASK, say('Noted the choices.'));
        await product.send('Help me choose the checks.');
        await product.answerSeveral(['Lint', 'Smoke test']);
        await product.waitIdle();
        expect(model.requests('main')[1]?.texts('tool').map((text) => JSON.parse(text) as unknown)).toEqual([{ answers: { [QUESTION]: 'Lint, Smoke test' } }]);
        await product.expectReply('Noted the choices.');
      },
    },
  },
  negative: {
    'fails without ticking anything when the question does not offer one of the options': {
      exceptVariants: { 'bare-editor': 'An editor without forms gets a permission request, which takes a single option.' },
      run: async ({ product, model }) => {
        model.script(ASK, say('Noted the choices.'));
        await product.send('Help me choose the checks.');
        await expect(product.answerSeveral(['Lint', 'Benchmarks'])).rejects.toThrow('found no option "Benchmarks"');
        await product.answerSeveral(['Unit tests', 'Smoke test']);
        await product.waitIdle();
        expect(model.requests('main')[1]?.texts('tool').map((text) => JSON.parse(text) as unknown)).toEqual([{ answers: { [QUESTION]: 'Unit tests, Smoke test' } }]);
        await product.expectReply('Noted the choices.');
      },
    },
    'fails when the question takes a single option': {
      exceptVariants: { 'bare-editor': 'An editor without forms gets a permission request, which takes a single option.' },
      run: async ({ product, model }) => {
        model.script(askUserQuestion({ questions: [{ question: QUESTION, header: 'Checks', options: OPTIONS, multi_select: false }] }), say('I will decide later.'));
        await product.send('Help me choose one check.');
        await expect(product.answerSeveral(['Lint', 'Smoke test'])).rejects.toThrow('lets the user pick several options');
        await product.dismissQuestion();
        await product.waitIdle();
        await product.expectReply('I will decide later.');
      },
    },
  },
});
