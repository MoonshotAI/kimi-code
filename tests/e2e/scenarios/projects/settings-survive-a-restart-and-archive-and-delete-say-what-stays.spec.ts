import { batch, call, held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const SETTINGS = {
  name: 'Atlas for tablets',
  goal: 'Bring the reader to tablets.',
  threadsAtOnce: 2,
  notifyMe: true,
  notifyThreads: 'When they need you or finish',
} as const;

scenario(
  'renaming, goal, threads at once and notifications survive a restart, a third thread waits its turn, and deleting says what stays',
  { onlyOn: ['desktop', 'web'], reason: 'Projects exist only in the app.' },
  async ({ product, model, workspace }) => {
    await product.startProject('Atlas Reader');
    await product.changeProjectSettings(SETTINGS);
    await product.expectProjectSettings(SETTINGS);
    await product.restart();
    await product.expectProjects(['Atlas for tablets']);
    await product.openProject('Atlas for tablets');
    await product.expectProjectSettings(SETTINGS);

    model.script(
      batch(
        call('ThreadCreate', { title: 'Read the logs', brief: 'Read every log.' }),
        call('ThreadCreate', { title: 'Check the routes', brief: 'Check every route.' }),
        call('ThreadCreate', { title: 'Write the report', brief: 'Write the whole report.' }),
      ),
      say('Two are on it, the third waits.'),
    );
    model.lane('main').unscripted({ reply: say('Noted.') });
    model.scriptFor('Read every log.', held('logs', say('The logs are clean.')));
    model.scriptFor('Check every route.', held('routes', say('All nine routes answer.')));
    model.scriptFor('Write the whole report.', say('The report is ready.'));
    await product.send('Read the logs, check the routes and write a report.');
    await product.expectReply('Two are on it, the third waits.');
    await product.expectThreads([
      { title: 'Read the logs', status: 'working' },
      { title: 'Check the routes', status: 'working' },
      { title: 'Write the report', status: 'queued' },
    ]);
    expect(model.requests('main')[0]?.rawBody, '模型知道项目的目标').toContain('Bring the reader to tablets.');
    model.hold('logs').release();
    await product.expectProjectLine('The report is ready.');
    await product.expectThreads([
      { title: 'Read the logs', status: 'idle' },
      { title: 'Check the routes', status: 'working' },
      { title: 'Write the report', status: 'idle' },
    ]);
    model.hold('routes').release();
    await product.expectProjectLine('All nine routes answer.');
    await product.waitIdle();

    await product.startProject('Borealis');
    await product.expectProjects(['Borealis', 'Atlas for tablets']);
    await product.archiveProject('Borealis');
    await product.expectProjects(['Atlas for tablets']);
    await product.deleteProject('Atlas for tablets', {
      deleted: ['4 roles Implementer, Researcher, Reviewer and 1 more'],
      stays: [`Your folder ${workspace.path('.')} and its code`, 'Its worktrees and branches', 'This project’s chat, which moves to Sessions'],
    });
    await product.expectProjects([]);
  },
);
