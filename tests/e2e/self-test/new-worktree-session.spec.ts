import { held, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('newWorktreeSession', {
  positive: {
    'starts a fresh conversation in one new checkout and sends its next message there': {
      git: {},
      workspace: { 'README.md': 'Source checkout\n' },
      run: async ({ product, model, workspace }) => {
        model.script(say('The source answer.'), say('The worktree answer.'));
        await product.send('Ask in the source checkout.');
        await product.waitIdle();
        await product.newWorktreeSession();
        await product.send('Ask in the worktree.');
        await product.waitIdle();
        await product.expectReply('The worktree answer.');
        const checkouts = await workspace.worktrees();
        expect(checkouts).toHaveLength(1);
        expect(await checkouts[0]!.read('README.md')).toBe('Source checkout\n');
        expect(model.requests('main')[1]?.texts('user')).toContain('Ask in the worktree.');
        expect(model.requests('main')[1]?.texts('user').some((text) => text.includes('Ask in the source checkout.'))).toBe(false);
        await workspace.expectFile('README.md', 'Source checkout\n');
        await product.openSession('Ask in the source checkout.');
      },
    },
  },
  negative: {
    'fails when the workspace is not a Git repository': {
      outsideGit: 'The case needs a workspace that is not a repository.',
      run: async ({ product, model, workspace }) => {
        await expect(product.newWorktreeSession()).rejects.toThrow(/cannot create a worktree here: .*not (?:inside )?a [Gg]it repository/);
        await expect(workspace.worktrees()).rejects.toThrow('drop the outsideGit option');
        model.script(say('The local answer.'));
        await product.send('Stay in the local folder.');
        await product.waitIdle();
        await product.expectReply('The local answer.');
      },
    },
    'fails while a turn is running': {
      git: {},
      run: async ({ product, model, workspace }) => {
        model.script(held('busy', say('Finished in the source checkout.'), 1));
        await product.send('Take your time in the source checkout.');
        await model.hold('busy').reached();
        await expect(product.newWorktreeSession()).rejects.toThrow('needs an idle product');
        model.hold('busy').release();
        await product.waitIdle();
        await product.expectReply('Finished in the source checkout.');
        expect(await workspace.worktrees()).toHaveLength(0);
      },
    },
  },
});
