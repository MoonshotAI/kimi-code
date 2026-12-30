import { call, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('expectManagedWorktrees', {
  positive: {
    'finds the worktree under its project, without a way to delete it': {
      git: {},
      workspace: { 'README.md': '# Atlas\n' },
      run: async ({ product, model }) => {
        await product.startProject('Atlas Reader');
        model.script(call('ThreadCreate', { title: 'Check the routes', brief: 'Check every route.', worktree: true }), say('It is on it.'));
        model.lane('main').unscripted({ reply: say('Noted.') });
        model.scriptFor('Check every route.', say('All nine routes answer.'));
        await product.send('Check the routes.');
        await product.expectProjectLine('From Check the routes All nine routes answer.');
        await product.waitIdle();
        await product.expectManagedWorktrees('Atlas Reader', ['Check the routes']);
      },
    },
  },
  negative: {
    'fails for a thread without a worktree': {
      git: {},
      workspace: { 'README.md': '# Atlas\n' },
      run: async ({ product, model }) => {
        await product.startProject('Atlas Reader');
        model.script(call('ThreadCreate', { title: 'Check the routes', brief: 'Check every route.', worktree: true }), say('It is on it.'));
        model.lane('main').unscripted({ reply: say('Noted.') });
        model.scriptFor('Check every route.', say('All nine routes answer.'));
        await product.send('Check the routes.');
        await product.expectProjectLine('From Check the routes All nine routes answer.');
        await product.waitIdle();
        await expect(product.expectManagedWorktrees('Atlas Reader', ['Paint the door'])).rejects.toThrow('did not find ["Paint the door"]');
      },
    },
  },
});
