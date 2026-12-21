import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('sendToBlockedWorktree', {
  positive: {
    'recognizes the failed step and holds the message until the user chooses local mode': {
      git: {},
      workspace: { 'guide.md': 'Original\n', '.gitattributes': 'guide.md filter=guide\n' },
      run: async ({ product, model, workspace }) => {
        model.script(say('The guide is open.'));
        await product.newWorktreeSession();
        await workspace.git(['config', 'filter.guide.smudge', 'false']);
        await workspace.git(['config', 'filter.guide.required', 'true']);
        await product.sendToBlockedWorktree('Show me the guide.');
        expect(model.requests('main')).toHaveLength(0);
        await product.resolveWorktreeFailure('local');
        await product.waitIdle();
        await product.expectReply('The guide is open.');
        expect(await workspace.worktrees()).toHaveLength(0);
      },
    },
  },
  negative: {
    'does not send a message from a local draft': {
      git: {},
      run: async ({ product, model }) => {
        await expect(product.sendToBlockedWorktree('Start a checkout.')).rejects.toThrow('needs a new Worktree draft');
        expect(model.requests('main')).toHaveLength(0);
        await product.expectComposer('');
      },
    },
  },
});
