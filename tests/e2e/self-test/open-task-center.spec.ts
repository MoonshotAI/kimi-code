import { call, say } from '@moonshot-ai/testkit/model';
import { expect, selfTest } from '../support/scenario';

selfTest('openTaskCenter', {
  positive: {
    'shows the instruction and conversation in the same task row': {
      config: { extra: { experimental: { cli: { workspace_task_center: true }, desktop: { workspace_task_center: true } } } },
      run: async ({ product, model }) => {
        model.script(call('CronCreate', { cron: '1 0 1 1 *', prompt: 'Read project notes.' }), say('Scheduled.'));
        await product.send('Schedule a reminder.');
        await product.approve();
        await product.waitIdle();
        await product.openTaskCenter({ instruction: 'Read project notes.', sourceSession: 'Schedule a reminder.' });
        await product.openSession('Schedule a reminder.');
      },
    },
  },
  negative: {
    'rejects a missing task after the empty state is visible': {
      config: { extra: { experimental: { cli: { workspace_task_center: true }, desktop: { workspace_task_center: true } } } },
      run: async ({ product, model }) => {
        model.script(say('Ready.'));
        await product.send('Open project notes.');
        await product.waitIdle();
        await expect(product.openTaskCenter({ instruction: 'Read project notes.', sourceSession: 'Open project notes.' })).rejects.toThrow('found empty');
        await product.openTaskCenter('empty');
        await product.openSession('Open project notes.');
      },
    },
  },
});
