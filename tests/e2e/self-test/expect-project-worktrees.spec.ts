import { call, say } from '@moonshot-ai/testkit/model';

import { expect, observedMismatch, selfTest } from '../support/scenario';

selfTest('expectProjectWorktrees', {
  positive: {
    'reads an empty list, then the worktree of a thread': {
      git: {},
      workspace: { 'README.md': '# Atlas\n' },
      run: async ({ product, model }) => {
        await product.startProject('Atlas Reader');
        await product.expectProjectWorktrees([]);
        model.script(call('ThreadCreate', { title: 'Check the routes', brief: 'Check every route.', worktree: true }), say('It is on it.'));
        model.lane('main').unscripted({ reply: say('Noted.') });
        model.scriptFor('Check every route.', say('All nine routes answer.'));
        await product.send('Check the routes.');
        await product.expectProjectLine('From Check the routes All nine routes answer.');
        await product.waitIdle();
        await product.expectProjectWorktrees([{ title: 'Check the routes', status: 'In use' }]);
      },
    },
  },
  negative: {
    'fails for another status and for an empty list': {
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
        const shown = [{ title: 'Check the routes', status: 'In use' }];
        await expect(product.expectProjectWorktrees([{ title: 'Check the routes', status: 'Spare' }], { against: shown })).rejects.toMatchObject(observedMismatch('lists ["Check the routes: In use"]'));
        await expect(product.expectProjectWorktrees([], { against: shown })).rejects.toMatchObject(observedMismatch('lists ["Check the routes: In use"]'));
      },
    },
  },
});
