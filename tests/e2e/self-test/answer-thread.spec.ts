import { call, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const QUESTION = call('AskUserQuestion', {
  questions: [{
    question: 'Which format should the report have?',
    header: 'Format',
    options: [{ label: 'A table', description: 'One row per route' }, { label: 'Plain text', description: 'A short summary' }],
  }],
});
const SECOND_QUESTION = call('AskUserQuestion', {
  questions: [{
    question: 'Who reads the report?',
    header: 'Readers',
    options: [{ label: 'The team', description: 'Short and technical' }, { label: 'Everyone', description: 'With an introduction' }],
  }],
});

selfTest('answerThread', {
  positive: {
    'answers one question in the project chat and the next one in the thread': {
      run: async ({ product, model }) => {
        await product.startProject('Atlas Reader');
        model.script(call('ThreadCreate', { title: 'Write the report', brief: 'Write the report.' }), say('It is on it.'));
        model.lane('main').unscripted({ reply: say('Noted.') });
        model.scriptFor('Write the report.', QUESTION, SECOND_QUESTION, say('The report is ready.'));
        await product.send('Write a report.');
        await product.expectThreads([{ title: 'Write the report', status: 'waiting on you' }]);
        await product.answerThread('Write the report', 'A table', 'project chat');
        await model.waitForRequest((request) => request.texts('tool').join('\n').includes('A table'));
        await product.expectThreads([{ title: 'Write the report', status: 'waiting on you' }]);
        await product.answerThread('Write the report', 'Everyone', 'thread');
        await product.expectProjectLine('The report is ready.');
        await product.waitIdle();
        const answers = model.requests().filter((request) => request.texts('user').join('\n').includes('Write the report.')).at(-1)?.texts('tool').join('\n');
        expect(answers).toContain('A table');
        expect(answers).toContain('Everyone');
      },
    },
  },
  negative: {
    'fails when the question has no such option': {
      run: async ({ product, model }) => {
        await product.startProject('Atlas Reader');
        model.script(call('ThreadCreate', { title: 'Write the report', brief: 'Write the report.' }), say('It is on it.'));
        model.lane('main').unscripted({ reply: say('Noted.') });
        model.scriptFor('Write the report.', QUESTION, say('The report is ready.'));
        await product.send('Write a report.');
        await product.expectThreads([{ title: 'Write the report', status: 'waiting on you' }]);
        await expect(product.answerThread('Write the report', 'A diagram', 'thread')).rejects.toThrow('could not press A diagram');
        await product.answerThread('Write the report', 'A table', 'thread');
        await product.expectProjectLine('The report is ready.');
        await product.waitIdle();
      },
    },
  },
});
