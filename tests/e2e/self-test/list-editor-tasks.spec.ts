import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('listEditorTasks', {
  positive: {
    'reads the empty task list without prompting the model': {
      run: async ({ product, model }) => {
        await product.listEditorTasks([]);
        expect(model.requests('main')).toHaveLength(0);
      },
    },
  },
  negative: {
    'does not borrow a matching task list from an earlier assistant reply': {
      run: async ({ product, model }) => {
        model.script(say('Background tasks (1):\n- bash-demo: Watch the pier (running)'));
        await product.send('Show an example of a task list.');
        await product.waitIdle();
        await product.expectReply('Watch the pier');
        await expect(product.listEditorTasks([{ id: 'bash-demo', description: 'Watch the pier' }])).rejects.toThrow('but /tasks returned ["No background tasks."]');
        expect(model.requests('main')).toHaveLength(1);
      },
    },
  },
});
