import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('resolveWorktreeFailure', {
  positive: {
    'retries the pending message in the new checkout without resubmitting it': {
      git: {},
      workspace: { 'index.txt': 'Start here.\n', '.gitattributes': 'index.txt filter=check\n' },
      run: async ({ product, model, workspace }) => {
        await product.newWorktreeSession();
        await workspace.git(['config', 'filter.check.required', 'true']);
        await workspace.git(['config', 'filter.check.smudge', 'false']);
        model.script(say('The new workspace is available.'));
        await product.sendToBlockedWorktree('Open the workspace.');
        await workspace.git(['config', '--unset', 'filter.check.required']);
        await product.resolveWorktreeFailure('retry');
        await product.waitIdle();
        await product.expectReply('The new workspace is available.');
        expect(model.requests('main')).toHaveLength(1);
        expect(await workspace.worktrees()).toHaveLength(1);
      },
    },
  },
  negative: {
    'ignores a failure message in an ordinary reply': {
      git: {},
      run: async ({ product, model, workspace }) => {
        model.script(say('Worktree creation failed. Retry or Use Local Mode.'));
        await product.send('Quote the troubleshooting guide.');
        await product.waitIdle();
        await product.expectReply('Worktree creation failed. Retry or Use Local Mode.');
        await expect(product.resolveWorktreeFailure('retry')).rejects.toThrow('found no failed Worktree creation');
        expect(model.requests('main')).toHaveLength(1);
        expect(await workspace.worktrees()).toHaveLength(0);
      },
    },
  },
});
