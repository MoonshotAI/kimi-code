import { call, say } from '@moonshot-ai/testkit/model';

import { expect, observedMismatch, selfTest } from '../support/scenario';

selfTest('expectScheduledTasks', {
  positive: {
    'reads folded empty state and expanded rows with their schedules and one-shot metadata': {
      clock: '2030-01-01T10:05:00Z',
      run: async ({ product, model }) => {
        model.script(
          say('Ready.'),
          call('CronCreate', { cron: '0 9 * * 1-5', prompt: 'Summarize yesterday commits\nInclude reverts' }),
          call('CronCreate', { cron: '30 16 1 12 *', prompt: 'Join release review', recurring: false }),
          say('Scheduled both.'),
        );
        await product.setPermissionMode('auto');
        await product.send('Hello');
        await product.waitIdle();
        await product.expectReply('Ready.');
        await product.expectScheduledTasks({ folded: true, count: 0 });

        await product.send('Schedule both reminders');
        await product.waitIdle();
        await product.expectReply('Scheduled both.');
        await product.expectScheduledTasks({
          folded: false,
          count: 2,
          rows: [
            { summary: 'Summarize yesterday commits', schedule: 'Weekdays at 09:00' },
            { summary: 'Join release review', schedule: 'Dec 1 at 16:30', meta: 'One-shot' },
          ],
        });
      },
    },
  },
  negative: {
    'fails when the folded state or listed rows differ from what Session info shows': {
      clock: '2030-01-01T10:05:00Z',
      run: async ({ product, model }) => {
        model.script(
          call('CronCreate', { cron: '0 9 * * 1-5', prompt: 'Summarize yesterday commits' }),
          say('Scheduled.'),
        );
        await product.setPermissionMode('auto');
        await product.send('Schedule it');
        await product.waitIdle();
        await product.expectReply('Scheduled.');
        const actual = {
          folded: false as const,
          count: 1,
          rows: [{ summary: 'Summarize yesterday commits', schedule: 'Weekdays at 09:00' }],
        };
        await expect(
          product.expectScheduledTasks({ folded: true, count: 1 }, { against: actual }),
        ).rejects.toMatchObject(observedMismatch('but Session info shows'));
        await expect(
          product.expectScheduledTasks(
            { folded: false, count: 1, rows: [{ summary: 'Other task', schedule: 'Weekdays at 09:00' }] },
            { against: actual },
          ),
        ).rejects.toMatchObject(observedMismatch('but Session info shows'));
        await product.expectScheduledTasks(actual);
      },
    },
  },
});
