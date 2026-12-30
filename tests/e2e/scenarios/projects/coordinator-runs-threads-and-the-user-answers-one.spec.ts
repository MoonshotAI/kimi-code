import { batch, call, say } from '@moonshot-ai/testkit/model';

import { scenario } from '../../support/scenario';

scenario(
  'the coordinator starts two threads, the user answers one, and each result leads back to its thread',
  { onlyOn: ['desktop', 'web'], reason: 'Projects exist only in the app.' },
  async ({ product, model }) => {
    await product.startProject('Atlas Reader');

    model.script(
      batch(
        call('ThreadCreate', { title: 'Check the routes', brief: 'Check every route.' }),
        call('ThreadCreate', { title: 'Write the report', brief: 'Write the report.' }),
      ),
      say('Both threads are on it.'),
    );
    model.lane('main').unscripted({ reply: say('Noted.') });
    model.scriptFor('Check every route.', say('All nine routes answer.'), say('The slowest route is search.'));
    model.scriptFor(
      'Write the report.',
      call('AskUserQuestion', {
        questions: [{
          question: 'Which format should the report have?',
          header: 'Format',
          options: [{ label: 'A table', description: 'One row per route' }, { label: 'Plain text', description: 'A short summary' }],
        }],
      }),
      say('The report is a table now.'),
    );

    await product.send('Check the routes and write a report.');
    await product.expectProjectLine('From Check the routes All nine routes answer.');
    await product.expectThreads([
      { title: 'Check the routes', status: 'idle' },
      { title: 'Write the report', status: 'waiting on you' },
    ]);

    await product.answerThread('Write the report', 'A table', 'project chat');
    await product.expectProjectLine('From Write the report The report is a table now.');
    await model.waitForRequest((request) => request.lane === 'main' && request.texts('user').join('\n').includes('The report is a table now.'));

    await product.followProjectLine('All nine routes answer.', 'Check the routes');
    await product.sendInThread('Check the routes', 'Which one is slowest?', 'The slowest route is search.');
    await product.expectThreads([
      { title: 'Check the routes', status: 'idle' },
      { title: 'Write the report', status: 'idle' },
    ]);
    await product.waitIdle();
  },
);
