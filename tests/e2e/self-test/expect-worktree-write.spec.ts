import { say, write } from '@moonshot-ai/testkit/model';

import { expect, selfTest, type ScenarioContext } from '../support/scenario';

const ask = { extra: { permission: { ask: [{ pattern: 'Write' }] } } };

async function pendingWrite({ product, model, workspace }: ScenarioContext<'desktop' | 'web'>) {
  model.script(write({ path: 'notes.txt', content: 'new\n' }), say('Request handled.'));
  await product.newWorktreeSession();
  await product.send('Save the notes.');
  const [checkout] = await workspace.worktrees();
  expect(checkout).toBeDefined();
  return checkout!;
}

selfTest('expectWorktreeWrite', {
  positive: {
    'compares the write with the checkout listed by Git before approving': {
      git: {}, config: ask,
      run: async (context) => {
        const checkout = await pendingWrite(context);
        await context.product.expectWorktreeWrite(checkout.path, 'notes.txt');
        await context.product.approve();
        await context.product.waitIdle();
        expect(await checkout.read('notes.txt')).toBe('new\n');
        await context.workspace.expectMissing('notes.txt');
      },
    },
  },
  negative: {
    'refuses the same filename under another root and keeps approval pending': {
      git: {}, config: ask,
      run: async (context) => {
        const checkout = await pendingWrite(context);
        await expect(context.product.expectWorktreeWrite(checkout.path + '-other', 'notes.txt')).rejects.toThrow('expected a write to');
        await context.product.expectWorktreeWrite(checkout.path, 'notes.txt');
        await context.product.reject();
        await context.product.waitIdle();
        await context.product.expectReply('Request handled.');
        await checkout.expectMissing('notes.txt');
        await context.workspace.expectMissing('notes.txt');
      },
    },
  },
});
