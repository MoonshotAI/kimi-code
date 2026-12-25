import { call, say, write } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('removeProjectWorktree', {
  positive: {
    'cancels and keeps the worktree, then saves copies and removes it': {
      git: {},
      workspace: { 'README.md': '# Atlas\n' },
      run: async ({ product, model, workspace }) => {
        await product.startProject('Atlas Reader');
        model.script(call('ThreadCreate', { title: 'Check the routes', brief: 'Check every route.', worktree: true }), say('It is on it.'));
        model.lane('main').unscripted({ reply: say('Noted.') });
        model.scriptFor('Check every route.', write({ path: 'draft.md', content: 'First draft.\n' }), say('All nine routes answer.'));
        await product.send('Check the routes.');
        await product.expectProjectLine('From Check the routes All nine routes answer.');
        await product.waitIdle();
        await product.markThreadDone('Check the routes');
        await product.removeProjectWorktree('Check the routes', ['draft.md'], 'cancel');
        expect(await workspace.worktrees()).toHaveLength(1);
        await product.removeProjectWorktree('Check the routes', ['draft.md'], 'remove');
        expect(await workspace.worktrees()).toHaveLength(0);
      },
    },
  },
  negative: {
    'cancels when other files would be lost, and refuses a worktree in use': {
      git: {},
      workspace: { 'README.md': '# Atlas\n' },
      run: async ({ product, model, workspace }) => {
        await product.startProject('Atlas Reader');
        model.script(call('ThreadCreate', { title: 'Check the routes', brief: 'Check every route.', worktree: true }), say('It is on it.'));
        model.lane('main').unscripted({ reply: say('Noted.') });
        model.scriptFor('Check every route.', write({ path: 'draft.md', content: 'First draft.\n' }), say('All nine routes answer.'));
        await product.send('Check the routes.');
        await product.expectProjectLine('From Check the routes All nine routes answer.');
        await product.waitIdle();
        await expect(product.removeProjectWorktree('Check the routes', ['draft.md'], 'remove')).rejects.toThrow('its thread still uses the folder');
        await product.markThreadDone('Check the routes');
        await expect(product.removeProjectWorktree('Check the routes', [], 'remove')).rejects.toThrow('so it cancelled');
        expect(await workspace.worktrees()).toHaveLength(1);
      },
    },
  },
});
