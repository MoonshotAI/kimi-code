import { call, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const MULTILINE_PROMPT = 'Audit the nightly build\nInclude Linux and macOS shards\nSummarize regressions';

scenario(
  'inspects scheduled tasks in the sidebar, shares collapse state only across non-empty sessions, and stops a task deleted there',
  {
    clock: '2030-01-01T10:05:00Z',
    onlyOn: ['desktop', 'web'],
    reason: 'Only Desktop and Web show scheduled tasks in the Session info sidebar; the terminal UI and an ACP editor inspect them only through the CronList tool.',
  },
  async ({ product, model, clock }) => {
    model.script(
      say('Ready to schedule.'),
      call('CronCreate', { cron: '0 9 * * 1-5', prompt: MULTILINE_PROMPT }),
      call('CronCreate', { cron: '30 16 1 12 *', prompt: 'Send the release note', recurring: false }),
      say('Scheduled two tasks.'),
      say('No schedule needed here.'),
      call('CronCreate', { cron: '0 * * * *', prompt: 'Ping the release room' }),
      say('Hourly ping scheduled.'),
      call('CronList', {}),
      say('Nothing is scheduled now.'),
    );

    await product.setPermissionMode('auto');

    await product.send('First watch');
    await product.waitIdle();
    await product.expectReply('Ready to schedule.');
    await product.expectScheduledTasks({ folded: true, count: 0 });

    await product.send('Add the build audit and release note tasks');
    await product.waitIdle();
    await product.expectReply('Scheduled two tasks.');

    const firstWatchRows = [
      { summary: 'Audit the nightly build', schedule: 'Weekdays at 09:00' },
      { summary: 'Send the release note', schedule: 'Dec 1 at 16:30', meta: 'One-shot' },
    ] as const;
    await product.expectScheduledTasks({ folded: false, count: 2, rows: firstWatchRows });
    await product.inspectScheduledTask('Audit the nightly build', {
      schedule: 'Weekdays at 09:00',
      cron: '0 9 * * 1-5',
      repeats: 'Recurring',
      prompt: MULTILINE_PROMPT,
    });

    await product.setScheduledTasksFolded(true);
    await product.expectScheduledTasks({ folded: true, count: 2 });

    await product.newSession();
    await product.send('Plain question');
    await product.waitIdle();
    await product.expectReply('No schedule needed here.');
    await product.expectScheduledTasks({ folded: true, count: 0 });
    await product.setScheduledTasksFolded(false);
    await product.expectScheduledTasks({ folded: false, count: 0, rows: [] });

    await product.newSession();
    await product.send('Hourly check');
    await product.waitIdle();
    await product.expectReply('Hourly ping scheduled.');
    await product.expectScheduledTasks({ folded: true, count: 1 });

    await product.setScheduledTasksFolded(false);
    await product.expectScheduledTasks({
      folded: false,
      count: 1,
      rows: [{ summary: 'Ping the release room', schedule: 'Hourly at minute 0' }],
    });

    await product.openSession('First watch');
    await product.expectScheduledTasks({ folded: false, count: 2, rows: firstWatchRows });

    await product.openSession('Plain question');
    await product.expectScheduledTasks({ folded: true, count: 0 });

    await product.openSession('Hourly check');
    await product.deleteScheduledTask('Ping the release room', 'cancel', 'row');
    await product.expectScheduledTasks({
      folded: false,
      count: 1,
      rows: [{ summary: 'Ping the release room', schedule: 'Hourly at minute 0' }],
    });

    await product.deleteScheduledTask('Ping the release room', 'confirm', 'dialog');
    await product.expectScheduledTasks({ folded: false, count: 0, rows: [] });

    await clock('2030-01-01T11:30:00Z');
    await product.send('Is anything still scheduled?');
    await product.waitIdle();
    await product.expectReply('Nothing is scheduled now.');

    const requests = model.requests('main');
    expect(requests.at(-1)?.texts('tool').at(-1), '侧边栏确认删除后，CronList 返回零个定时任务').toContain('cron_jobs: 0');
    expect(
      requests.at(-1)?.texts('user').filter((text) => text.includes('<cron-fire')),
      '拨过整点后，已从侧边栏删除的任务没有触发',
    ).toHaveLength(0);
  },
);
