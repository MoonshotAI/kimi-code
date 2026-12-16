import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest, type ScenarioContext } from '../support/scenario';

const title = 'Plan the walk';

async function begin({ product, model }: ScenarioContext<'desktop' | 'web'>) {
  model.script(say('The walk is ready.'));
  await product.newWorktreeSession();
  await product.send(title);
  await product.waitIdle();
  await product.expectReply('The walk is ready.');
}

selfTest('refreshWorktrees', {
  positive: {
    'checks the linked session and the size for a new checkout': {
      git: {}, workspace: { 'notes.md': 'A short walk.\n' },
      run: async (context) => {
        await begin(context);
        await context.product.refreshWorktrees({ [title]: 0 }, 0);
        expect(await context.workspace.worktrees()).toHaveLength(1);
      },
    },
  },
  negative: {
    'refuses another title or a wrong size even if a checkout exists': {
      git: {}, workspace: { 'notes.md': 'A short walk.\n' },
      run: async (context) => {
        await begin(context);
        const { product } = context;
        await expect(product.refreshWorktrees({ Plan: 0 }, 0)).rejects.toThrow('needs one linked checkout');
        await expect(product.refreshWorktrees({ [title]: 2 }, 2)).rejects.toThrow('expected 2 MB');
        await expect(product.refreshWorktrees({ [title]: 0 }, 1)).rejects.toThrow('expected a total of 1 MB');
        await product.expectReply('The walk is ready.');
      },
    },
  },
});
