import { call, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('setScheduledTasksFolded', {
  positive: {
    'folds an open section and opens a folded one': {
      clock: '2030-01-01T10:05:00Z',
      run: async ({ product, model }) => {
        model.script(
          call('CronCreate', { cron: '0 9 * * 1-5', prompt: 'Morning check' }),
          say('Scheduled.'),
        );
        await product.setPermissionMode('auto');
        await product.send('Schedule morning check');
        await product.waitIdle();
        await product.expectReply('Scheduled.');
        await product.expectScheduledTasks({
          folded: false,
          count: 1,
          rows: [{ summary: 'Morning check', schedule: 'Weekdays at 09:00' }],
        });

        await product.setScheduledTasksFolded(true);
        await product.expectScheduledTasks({ folded: true, count: 1 });

        await product.setScheduledTasksFolded(false);
        await product.expectScheduledTasks({
          folded: false,
          count: 1,
          rows: [{ summary: 'Morning check', schedule: 'Weekdays at 09:00' }],
        });
      },
    },
  },
  negative: {
    'fails when Scheduled tasks is already in the requested folded state': {
      clock: '2030-01-01T10:05:00Z',
      run: async ({ product, model }) => {
        model.script(say('Ready.'));
        await product.send('Start empty');
        await product.waitIdle();
        await product.expectReply('Ready.');
        await expect(product.setScheduledTasksFolded(true)).rejects.toThrow('already folded');
        await product.setScheduledTasksFolded(false);
        await expect(product.setScheduledTasksFolded(false)).rejects.toThrow('already open');
      },
    },
  },
});
