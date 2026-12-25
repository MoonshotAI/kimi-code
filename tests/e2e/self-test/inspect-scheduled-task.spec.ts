import { call, say } from '@moonshot-ai/testkit/model';

import { expect, observedMismatch, selfTest } from '../support/scenario';

const PROMPT = 'Check build status\nInclude flaky suites\nReport to channel';

selfTest('inspectScheduledTask', {
  positive: {
    'opens the task detail dialog, reads its structured fields and multiline prompt, and closes it': {
      clock: '2030-01-01T10:05:00Z',
      run: async ({ product, model }) => {
        model.script(
          call('CronCreate', { cron: '*/15 * * * *', prompt: PROMPT }),
          say('Scheduled.'),
        );
        await product.setPermissionMode('auto');
        await product.send('Watch the build');
        await product.waitIdle();
        await product.expectReply('Scheduled.');
        await product.inspectScheduledTask('Check build status', {
          schedule: 'Every 15 minutes',
          cron: '*/15 * * * *',
          repeats: 'Recurring',
          prompt: PROMPT,
        });
      },
    },
  },
  negative: {
    'fails when folded, missing, or mismatched, and still closes the detail dialog': {
      clock: '2030-01-01T10:05:00Z',
      run: async ({ product, model }) => {
        model.script(
          call('CronCreate', { cron: '*/15 * * * *', prompt: PROMPT }),
          say('Scheduled.'),
        );
        await product.setPermissionMode('auto');
        await product.send('Watch the build');
        await product.waitIdle();
        await product.expectReply('Scheduled.');

        const actual = {
          schedule: 'Every 15 minutes',
          cron: '*/15 * * * *',
          repeats: 'Recurring',
          prompt: PROMPT,
        };
        await expect(
          product.inspectScheduledTask('Missing task', actual),
        ).rejects.toThrow('expected one scheduled task');
        await expect(
          product.inspectScheduledTask('Check build status', { ...actual, prompt: 'Different prompt' }, { against: actual }),
        ).rejects.toMatchObject(observedMismatch('but the detail dialog shows'));

        await product.setScheduledTasksFolded(true);
        await expect(product.inspectScheduledTask('Check build status', actual)).rejects.toThrow('needs Scheduled tasks open');
      },
    },
  },
});
