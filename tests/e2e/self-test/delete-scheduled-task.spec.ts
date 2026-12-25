import { call, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('deleteScheduledTask', {
  positive: {
    'cancels or confirms deletion from both the task row and the detail dialog': {
      clock: '2030-01-01T10:05:00Z',
      run: async ({ product, model }) => {
        model.script(
          call('CronCreate', { cron: '0 9 * * 1-5', prompt: 'First task' }),
          call('CronCreate', { cron: '30 16 1 12 *', prompt: 'Second task', recurring: false }),
          say('Both scheduled.'),
        );
        await product.setPermissionMode('auto');
        await product.send('Create two tasks');
        await product.waitIdle();
        await product.expectReply('Both scheduled.');

        await product.deleteScheduledTask('First task', 'cancel', 'row');
        await product.expectScheduledTasks({
          folded: false,
          count: 2,
          rows: [
            { summary: 'First task', schedule: 'Weekdays at 09:00' },
            { summary: 'Second task', schedule: 'Dec 1 at 16:30', meta: 'One-shot' },
          ],
        });

        await product.deleteScheduledTask('First task', 'confirm', 'row');
        await product.expectScheduledTasks({
          folded: false,
          count: 1,
          rows: [{ summary: 'Second task', schedule: 'Dec 1 at 16:30', meta: 'One-shot' }],
        });

        await product.deleteScheduledTask('Second task', 'cancel', 'dialog');
        await product.expectScheduledTasks({
          folded: false,
          count: 1,
          rows: [{ summary: 'Second task', schedule: 'Dec 1 at 16:30', meta: 'One-shot' }],
        });

        await product.deleteScheduledTask('Second task', 'confirm', 'dialog');
        await product.expectScheduledTasks({ folded: false, count: 0, rows: [] });
      },
    },
  },
  negative: {
    'fails when Scheduled tasks is folded or does not list the task': {
      clock: '2030-01-01T10:05:00Z',
      run: async ({ product, model }) => {
        model.script(
          call('CronCreate', { cron: '0 9 * * 1-5', prompt: 'Only task' }),
          say('Scheduled.'),
        );
        await product.setPermissionMode('auto');
        await product.send('Create one task');
        await product.waitIdle();
        await product.expectReply('Scheduled.');

        await expect(product.deleteScheduledTask('Unknown task', 'confirm')).rejects.toThrow('expected one scheduled task');
        await product.setScheduledTasksFolded(true);
        await expect(product.deleteScheduledTask('Only task', 'confirm')).rejects.toThrow('needs Scheduled tasks open');
      },
    },
  },
});
