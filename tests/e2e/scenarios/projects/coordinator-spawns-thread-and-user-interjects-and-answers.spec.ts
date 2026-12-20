import { call, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'shows spawned Thread progress and wrap-up in Overview, lets the user interject in Thread panel, and answers its question',
  {
    onlyOn: ['desktop', 'web'],
    reason: 'Projects Overview and interactive Thread panels exist only in Desktop and Web.',
  },
  async ({ product, model }) => {
    await product.createBetaProject({
      name: 'Orbit Launch',
      description: 'Parallel thread verification',
    });

    model.script(
      call('ThreadCreate', {
        title: 'API Auditor',
        brief: 'Audit the endpoints and wrap up.',
      }),
      say('Started API Auditor thread.'),
      say('Received API Auditor completion.'),
      say('Received API Auditor follow-up.'),
    );
    model.lane('subagent').script(
      call('TurnProgress', {
        items: [
          { content: 'Check REST routes', status: 'completed' },
          { content: 'Summarize findings', status: 'in_progress' },
        ],
      }),
      call('WrapUp', {
        recap: 'All Project REST routes verified.',
      }),
      say('Finished initial audit.'),
      call('AskUserQuestion', {
        questions: [
          {
            question: 'Which report format do you prefer?',
            header: 'Format',
            options: [
              { label: 'Compact table', description: 'Concise markdown table', recommended: true },
              { label: 'Detailed prose', description: 'Section-by-section narrative' },
            ],
          },
        ],
      }),
      say('Prepared compact table report.'),
    );

    await product.send('Spawn API Auditor to verify our endpoints.');
    await product.expectReply('Received API Auditor completion.');
    await product.expectProjectOverview([
      { title: 'API Auditor', status: 'idle', summary: 'All Project REST routes verified.' },
    ]);

    await product.sendInProjectThread('API Auditor', 'Draft the release report.', 'Which report format do you prefer?');
    await product.expectProjectOverview([{ title: 'API Auditor', status: 'waiting_on_you' }]);

    await product.answerInProjectThread('API Auditor', 'Compact table');
    await product.expectProjectOverview([{ title: 'API Auditor', status: 'idle' }]);
    await product.expectReply('Received API Auditor follow-up.');

    const answerToolText = model.requests('subagent')[4]?.texts('tool').join('\n') ?? '';
    expect(answerToolText, '用户在 Thread 面板作答后将选择原样交给 Thread 模型').toContain('Compact table');
  },
);
