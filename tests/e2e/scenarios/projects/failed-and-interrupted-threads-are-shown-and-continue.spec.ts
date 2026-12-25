import { batch, call, held, httpError, say } from '@moonshot-ai/testkit/model';

import { scenario } from '../../support/scenario';

scenario(
  'a failed thread says so, and a thread interrupted by a restart continues where the user left it',
  { onlyOn: ['desktop', 'web'], reason: 'Projects exist only in the app.' },
  async ({ product, model }) => {
    await product.startProject('Atlas Reader');

    model.script(
      batch(
        call('ThreadCreate', { title: 'Read the logs', brief: 'Read the logs.' }),
        call('ThreadCreate', { title: 'Compare the drafts', brief: 'Compare the drafts.' }),
      ),
      say('Both threads are on it.'),
    );
    model.lane('main').unscripted({ reply: say('Noted.') });
    model.scriptFor('Read the logs.', httpError(400, { message: 'the log model is gone' }));
    model.scriptFor('Compare the drafts.', held('drafts', say('Never said.')), say('The second draft is better.'));

    await product.send('Read the logs and compare the drafts.');
    await model.hold('drafts').reached();
    await product.expectProjectLine('From Read the logs the log model is gone Couldn’t finish');
    await product.expectThreads([
      { title: 'Compare the drafts', status: 'working' },
      { title: 'Read the logs', status: 'failed' },
    ]);

    await product.expectReply('Noted.');
    await product.restart();
    await product.openProject('Atlas Reader');
    await product.expectThreads([
      { title: 'Compare the drafts', status: 'interrupted' },
      { title: 'Read the logs', status: 'failed' },
    ]);
    await product.continueThreads();
    await product.expectProjectLine('From Compare the drafts The second draft is better.');
    await product.expectThreads([
      { title: 'Compare the drafts', status: 'idle' },
      { title: 'Read the logs', status: 'failed' },
    ]);
    await product.waitIdle();
  },
);
