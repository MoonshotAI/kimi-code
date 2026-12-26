import { askUserQuestion, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const TARGET = 'Where should it go?';
const PACE = 'How should it roll out?';
const FORMS = { 'bare-editor': 'An editor without forms gets a permission request, which carries a single question.' };
const ASK = askUserQuestion({
  questions: [
    { question: TARGET, header: 'Target', options: [{ label: 'Staging' }, { label: 'Production' }] },
    { question: PACE, header: 'Pace', options: [{ label: 'All at once' }, { label: 'Canary first' }] },
  ],
});

selfTest('answerEach', {
  positive: {
    'picks one option for each question and submits them together': {
      exceptVariants: FORMS,
      run: async ({ product, model }) => {
        model.script(ASK, say('Noted both.'));
        await product.send('Plan the release.');
        await product.answerEach(['Production', 'All at once']);
        await product.waitIdle();
        expect(model.requests('main')[1]?.texts('tool').map((text) => JSON.parse(text) as unknown)).toEqual([{ answers: { [TARGET]: 'Production', [PACE]: 'All at once' } }]);
        await product.expectReply('Noted both.');
      },
    },
  },
  negative: {
    'fails when a question does not offer the option': {
      exceptVariants: FORMS,
      run: async ({ product, model }) => {
        model.script(ASK, say('I will decide later.'));
        await product.send('Plan the release.');
        await expect(product.answerEach(['Production', 'Next week'])).rejects.toThrow('"Next week" at question 2');
        await product.dismissQuestion();
        await product.waitIdle();
        await product.expectReply('I will decide later.');
      },
    },
    'fails when the model asked more questions than there are answers': {
      exceptVariants: FORMS,
      run: async ({ product, model }) => {
        const third = { question: 'Who should approve it?', header: 'Review', options: [{ label: 'The author' }, { label: 'The whole team' }] };
        model.script(
          askUserQuestion({
            questions: [
              { question: TARGET, header: 'Target', options: [{ label: 'Staging' }, { label: 'Production' }] },
              { question: PACE, header: 'Pace', options: [{ label: 'All at once' }, { label: 'Canary first' }] },
              third,
            ],
          }),
          say('I will decide later.'),
        );
        await product.send('Plan the release.');
        await expect(product.answerEach(['Production', 'All at once'])).rejects.toThrow('give one answer for each question');
        await product.dismissQuestion();
        await product.waitIdle();
        await product.expectReply('I will decide later.');
      },
    },
  },
});
