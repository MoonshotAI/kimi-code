import { say, write } from '@moonshot-ai/testkit/model';

import { expect, selfTest, type ScenarioContext, type WorktreeCheckout } from '../support/scenario';

const CONTENT = 'Keep this work.\n';
const ASK_BEFORE_WRITING = { extra: { permission: { ask: [{ pattern: 'Write' }] } } };

async function createDirtyWorktree({ product, model, workspace }: ScenarioContext<'tui' | 'desktop' | 'web'>): Promise<WorktreeCheckout> {
  model.script(say('The source answer.'), write({ path: 'notes.md', content: CONTENT }), say('Saved the notes.'));
  await product.send('Ask in the source checkout.');
  await product.waitIdle();
  await product.newWorktreeSession();
  await product.send('Write notes.md in the worktree.');
  await product.approve();
  await product.waitIdle();
  await product.expectTool({ name: 'Write', target: 'notes.md', status: 'done' });
  const checkouts = await workspace.worktrees();
  expect(checkouts).toHaveLength(1);
  expect(await checkouts[0]!.read('notes.md')).toBe(CONTENT);
  await product.openSession('Ask in the source checkout.');
  return checkouts[0]!;
}

selfTest('deleteWorktree', {
  positive: {
    'keeps uncommitted files on cancellation, then deletes only the checkout': {
      git: {},
      config: ASK_BEFORE_WRITING,
      run: async (context) => {
        const { product, workspace } = context;
        const checkout = await createDirtyWorktree(context);
        await product.deleteWorktree('keep', 1);
        expect((await workspace.worktrees()).map((entry) => entry.path)).toEqual([checkout.path]);
        expect(await checkout.read('notes.md')).toBe(CONTENT);
        await product.deleteWorktree('delete', 1);
        expect(await workspace.worktrees()).toHaveLength(0);
        await expect(checkout.read('.')).rejects.toThrow(/ENOENT/);
        await product.expectSessions(['Ask in the source checkout.', 'Write notes.md in the worktree.']);
        await workspace.expectMissing('notes.md');
      },
    },
    'accepts the no-uncommitted-files confirmation for a clean checkout': {
      git: {},
      run: async ({ product, model, workspace }) => {
        model.script(say('The source answer.'), say('The clean worktree answer.'));
        await product.send('Ask in the source checkout.');
        await product.waitIdle();
        await product.newWorktreeSession();
        await product.send('Keep this worktree clean.');
        await product.waitIdle();
        await product.openSession('Ask in the source checkout.');
        await product.deleteWorktree('keep', 0);
        expect(await workspace.worktrees()).toHaveLength(1);
        await product.deleteWorktree('delete', 0);
        expect(await workspace.worktrees()).toHaveLength(0);
      },
    },
  },
  negative: {
    'fails when the loss count differs and leaves the checkout intact': {
      git: {},
      config: ASK_BEFORE_WRITING,
      run: async (context) => {
        const checkout = await createDirtyWorktree(context);
        await expect(context.product.deleteWorktree('delete', 0)).rejects.toThrow('warns about 1 uncommitted file(s), but the scenario expected 0');
        expect((await context.workspace.worktrees()).map((entry) => entry.path)).toEqual([checkout.path]);
        expect(await checkout.read('notes.md')).toBe(CONTENT);
        await context.product.deleteWorktree('delete', 1);
        expect(await context.workspace.worktrees()).toHaveLength(0);
      },
    },
    'fails when there is no worktree besides the source checkout': {
      git: {},
      run: async ({ product, model, workspace }) => {
        await expect(product.deleteWorktree('delete', 0)).rejects.toThrow('needs exactly one worktree besides the source checkout; found 0');
        expect(await workspace.worktrees()).toHaveLength(0);
        model.script(say('Still in the source checkout.'));
        await product.send('Continue in the source checkout.');
        await product.waitIdle();
        await product.expectReply('Still in the source checkout.');
      },
    },
  },
});
